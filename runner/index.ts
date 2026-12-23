#!/usr/bin/env bun
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { FILE_TRANSFER_LIMIT } from "../lib/media-limits";
import { failureText, updateFailure } from "./update-errors";
import { turnErrorCode, type TurnErrorCode } from "../lib/turn-errors";
import { MachineHost, projectDirectory } from "./machine-host";
import { createSteerDelivery, steerRunningTurn, type SteerDelivery } from "./task-steering";
import { createReplyStream, streamFlushMs } from "./stream-reply";
/**
 * Assistant's runner: the piece that lets Assistant work on this machine.
 *
 * How it connects, and why that shape:
 *
 *   This process dials out to Perry's server: calls are plain HTTP requests,
 *   and a server-sent event stream says when a query it follows has changed,
 *   so new turns reach it over the connection it opened. Nothing listens
 *   on a port here. There is no inbound firewall rule, no tunnel and no public
 *   address, so this machine cannot be found by anyone scanning the internet.
 *   That is the single most important line in this file.
 *
 * The work itself is done by an engine: a coding agent on this machine,
 * signed in with the owner's own subscription (runner/engine.ts; Codex is the
 * first, runner/engines/codex.ts). This file knows engines only through that
 * interface.
 *
 * What protects you, in order of how much it actually matters:
 *
 *   1. This process. Close the terminal, or stop the service, and Assistant
 *      has no hands again.
 *   2. Approval. Whatever the engine wants to do beyond its sandbox is
 *      decided by the chat's access (convex/approvals.ts): on Ask it waits for
 *      you, here, in the dashboard or where you are talking; on Auto a
 *      reviewer clears routine actions first and asks you about the rest. A
 *      rule you saved with "Always allow" runs it either way. A request from
 *      no chat follows the runner's own policy (--policy ask|review|trust).
 *      The access is the chat's at the moment of asking: one changed while a
 *      turn runs applies to that turn, and its engine is told (setAccess).
 *   3. The engine's sandbox. Codex works in the directory you chose, and may
 *      write only there and in Perry's own folders (runner/engines/codex.ts).
 *   4. A denylist of commands that are never worth running.
 *
 *   A chat the owner put on Full access gives up 2 and 3 for its turns: the
 *   engine runs without its sandbox, and nothing waits for you. They still
 *   show in the run's trace. Codex still asks this process about each command,
 *   answered at once, so the chat can be put back on Ask or Auto mid-turn;
 *   Claude Code and ACP agents are switched back instead.
 *
 * Nothing here runs at boot or survives a reboot unless you ask for it with
 * `pnpm run service install` (scripts/service.ts). Without a terminal, as a
 * service, approvals are asked in the dashboard only.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile, writeFile, mkdir, rm, stat } from "node:fs/promises";
import { hostname, platform } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { approvalPath } from "./approval-path";
import { createInterface } from "node:readline/promises";
import { BackendClient } from "../client/backend";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { api } from "../convex/_generated/api";
import { ACCESS_LABELS, runLabel } from "../convex/lib/commands";
import { ENGINE_LABELS, ENGINES, refusal, updateOf, versionIn } from "../convex/lib/engines";
import { effortFor, modelFor, tierOf } from "../convex/lib/routing";
import { skillsNamedIn } from "../convex/lib/skills";
import {
  defuse, optionOf, skillNote, type Access, type Engine, type EngineKind, type EngineRequest, type EngineStatus, type GeneratedImage, type LoginFlow, type NamedSkill, type PerryTools,
  type TurnHandle, type TurnResult, type TurnSink,
} from "./engine";
import { createEngines } from "./engines";
import { readable } from "./readable";
import { review } from "./review";
import { draftFollowUp, writeUpMeeting } from "./meeting-notes";
import { suggestFollowUp } from "./suggestion";
import { nameChat } from "./title";
import { asNode, ensureHome, HOME, isPrebuilt, PATHS, perryFile, readRunnerConfig, steady, writeRunnerConfig, type RunnerConfig } from "./home";
import { installCoreSkills } from "./core-skills";
import { TurnTrace } from "./trace";
import { appOf } from "./apps";
import { addEngineBins, installPlan, runUpdate, updatePlan, withVersions } from "./versions";
import { cliWatcher } from "./cli-watch";
import { compileCacheDir } from "../pet/compile-cache.js";
import { TURN_IDLE_MIN, TURN_MAX_MIN } from "../convex/lib/turnLimits";
import { LIMIT_HIT, LIMITS_EVERY_MS } from "../convex/lib/usage";

// Perry's compile cache (scripts/perry.ts) is for this process, which Node has already set up from it: the engines and
// commands it starts are not handed it, or they would cache their own code into it.
if (process.env.NODE_COMPILE_CACHE === compileCacheDir(HOME)) delete process.env.NODE_COMPILE_CACHE;

const CONFIG_DIR = HOME;
/** Finished turns not yet delivered. The folder keeps its name from before engines, so none is lost on update. */
const TURN_RESULTS = PATHS.codexResults;

const CHECKIN_MS = 30_000;
/**
 * The heartbeat's look at the engines runs each one's CLI (its version, its sign-in, its models), about a dozen
 * programs a minute with every engine installed (issue #736). A look that finds what the last one found waits twice as
 * long for the next, up to this; one that finds a change, a sign-in, an update or Settings' refresh looks again at once
 * and every check-in after.
 */
const ENGINE_LOOK_MAX_MS = 5 * 60_000;
/** Matches APPROVAL_TTL_MS in convex/approvals.ts: an unanswered request is declined. */
const APPROVAL_TIMEOUT_MS = 10 * 60_000;
/** Shared files past this stay on the machine rather than go to Convex for Telegram. */
const SHARED_UPLOAD_LIMIT = FILE_TRANSFER_LIMIT;
/**
 * The turn watchdog, for a turn that is stuck rather than long: one quiet (no
 * words, no step, no approval waiting) for TURN_IDLE_MS, or running past
 * TURN_TIMEOUT_MS, is interrupted, and its engine ended, process group and
 * all, if it has not stopped KILL_GRACE_MS later. The agent can ask for longer
 * first (take_longer, convex/mcp.ts); both are in convex/lib/turnLimits.ts,
 * and PERRY_TURN_IDLE_MS and PERRY_TURN_TIMEOUT_MS change them here.
 */
const TURN_IDLE_MS = Number(process.env.PERRY_TURN_IDLE_MS) || TURN_IDLE_MIN * 60_000;
const TURN_TIMEOUT_MS = Number(process.env.PERRY_TURN_TIMEOUT_MS) || TURN_MAX_MIN * 60_000;
/** How often the watchdog looks. */
const WATCHDOG_TICK_MS = 5_000;
/** A compaction waits on its own for up to ten minutes; this is past that. */
const COMPACT_TIMEOUT_MS = 11 * 60_000;
const KILL_GRACE_MS = 30_000;
/** Perry's tools over stdio, for engines that take MCP servers only as a command. */
const MCP_BRIDGE = perryFile("runner", "mcp-bridge");

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;
const cyan = (s: string) => `\x1b[36m${s}\x1b[0m`;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

type Policy = "ask" | "review" | "trust";
/** The policy lives on the runner's record in Convex; `auto` in runner.json is from before policies. */
type Flags = RunnerConfig & { policy?: Policy; help?: boolean };
const POLICIES: Policy[] = ["ask", "review", "trust"];
type TurnRecord = { response?: string; errorCode?: TurnErrorCode; error?: string; stopped?: boolean; compacted?: boolean; model?: string; media?: Array<{ storageId?: Id<"_storage">; localPath?: string; fileName: string; contentType: string }> };

/**
 * Commands that are never a good idea from an agent, regardless of approval.
 *
 * This is a backstop, not the security model. A denylist cannot catch every
 * dangerous command and does not try to. The approval prompt is the real
 * control; this only removes the most obviously catastrophic typos.
 */
const DENY = [
  { pattern: /\brm\s+(-[a-zA-Z]*\s+)*(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)\b[^|;&]*\s\/(?:\s|$)/, why: "rm -rf on the filesystem root" },
  { pattern: /\bmkfs(\.\w+)?\b/, why: "formatting a filesystem" },
  { pattern: /\bdd\b[^|;&]*\bof=\/dev\//, why: "writing directly to a device" },
  { pattern: />\s*\/dev\/[sh]d[a-z]/, why: "writing directly to a disk" },
  { pattern: /:\(\)\s*\{\s*:\|\s*:&\s*\}\s*;\s*:/, why: "a fork bomb" },
  { pattern: /\bshutdown\b|\breboot\b|\bhalt\b/, why: "shutting down the machine" },
  { pattern: /\bdiskutil\s+(eraseDisk|eraseVolume|reformat)\b/, why: "erasing a disk" },
  { pattern: /\bFormat-Volume\b|\bClear-Disk\b/, why: "erasing a disk" },
  { pattern: /\bchmod\s+(-[a-zA-Z]+\s+)*777\s+\/(?:\s|$)/, why: "opening the filesystem root" },
  { pattern: /\bhistory\s+-c\b|\brm\b[^|;&]*\.bash_history/, why: "covering its tracks" },
];

function denied(command: string): string | null {
  for (const rule of DENY) {
    if (rule.pattern.test(command)) return rule.why;
  }
  return null;
}

// --- Config --------------------------------------------------------------

function parseArgs(argv: string[]): Flags {
  const args: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--policy") {
      const policy = argv[++i] as Policy;
      if (!POLICIES.includes(policy)) {
        console.error(`\n${red(`--policy is one of ${POLICIES.join(", ")}.`)}\n`);
        process.exit(1);
      }
      args.policy = policy;
    }
    // The older flags, kept as aliases.
    else if (arg === "--auto") args.policy = "trust";
    else if (arg === "--no-auto") args.policy = "ask";
    else if (arg === "--url") args.url = argv[++i];
    else if (arg === "--token") args.token = argv[++i];
    else if (arg === "--dir") args.dir = argv[++i];
    else if (arg === "--name") args.name = argv[++i];
    else if (arg === "--help" || arg === "-h") args.help = true;
  }
  return args;
}

// --- Main ----------------------------------------------------------------

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(
      `\n${bold("Assistant runner")}  ${dim(`${platform()}, home ${HOME}`)}\n\n` +
        `  ${process.versions.bun ? "bun runner/index.ts" : "node runner/index.mjs"} [--url <convex url>] [--token <token>] [--dir <folder>] [--name <name>] [--policy ask|review|trust]\n\n` +
        dim(`  Flags are saved to ${PATHS.runnerConfig}; later runs need none.\n`),
    );
    return;
  }
  const stored = readRunnerConfig();

  let url = flags.url ?? stored.url ?? process.env.PERRY_SERVER_URL;
  let token = flags.token ?? stored.token ?? process.env.PERRY_RUNNER_TOKEN;

  // On the machine Perry is installed on, its server connects this runner as it starts (server/index.ts).
  if (!url || !token) {
    console.log(dim("  Waiting for Perry's server to connect this computer…"));
    // Prebuilt there is no pnpm: another computer joins from its own Perry app (Settings → Devices).
    if (!isPrebuilt()) console.log(dim(`  On another machine: ${bold("pnpm run connect -- --url <server url> --token <token>")}`));
    while (!url || !token) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const fresh = readRunnerConfig();
      url = fresh.url;
      token = fresh.token;
    }
  }

  ensureHome();
  holdLock(token);
  // Perry's own skills (skills/), into the skills folder; one that will not copy is only missing.
  try {
    const added = installCoreSkills();
    if (added.length) console.log(dim(`Skills updated: ${added.join(", ")}`));
  } catch (error) {
    console.error(`Could not install Perry's skills: ${error instanceof Error ? error.message : String(error)}`);
  }
  // Started by the Windows logon task, which cannot end what it started: `pnpm run service stop` ends this PID.
  const pidFile = process.env.PERRY_SERVICE_PID_FILE;
  if (pidFile) {
    mkdirSync(dirname(pidFile), { recursive: true });
    writeFileSync(pidFile, String(process.pid));
  }

  // Inside a release (its folder is where `perry run` starts it), by the link to the release in use: a version's own
  // folder goes once a newer release replaces it, and one kept from before is put right here.
  const workdir = steady(resolve(flags.dir ?? stored.dir ?? process.cwd()));
  if (!existsSync(workdir)) {
    console.error(`\n${red(`No such directory: ${workdir}`)}\n`);
    process.exit(1);
  }

  const name = flags.name ?? stored.name ?? hostname();

  const { auto: _legacy, ...kept } = stored;
  writeRunnerConfig({ ...kept, url, token, dir: workdir, name });

  // The policy can change from the dashboard at any time, so the terminal is always ready to ask.
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  const client = new BackendClient(url, { key: token });
  const machineHost = new MachineHost(client, token, workdir);
  await machineHost.start();
  process.on("exit", () => machineHost.stop());

  // Available to startup and regular check-ins; the Active type is declared below.
  const active = new Map<string, Active>();
  const checkIn = async (policy?: Policy) => {
    try {
      return await client.mutation(api.runner.checkIn, {
        token,
        activeTurnIds: [...active.values()].map((turn) => turn.jobId),
        platform: platform(),
        hostname: hostname(),
        workdir,
        policy,
      });
    } catch (error) {
      console.error(red(`  check-in failed: ${message(error)}`));
      return null;
    }
  };

  // A --policy flag sets the policy once; after that the dashboard's choice stands.
  await checkIn(flags.policy);
  console.log(`\n${bold("Assistant runner")}`);
  console.log(dim(`  machine    ${name} (${platform()})`));
  console.log(dim(`  directory  ${workdir}`));
  console.log(dim("  access     set per chat: Ask, Auto or Full access, from the chat or Settings"));
  console.log(dim(`  connection outbound only, nothing is listening here`));
  const stopWith = process.stdin.isTTY ? "Ctrl-C" : isPrebuilt() ? "Quit Perry (the Perry app's menu), or `perry stop`," : "`pnpm run service stop`";
  console.log(dim(`\n  ${stopWith} takes Assistant's hands away.\n`));

  /**
   * Subscribe for as long as the runner lives. A query can fail for a moment
   * (a Convex timeout, a redeploy), and without an error handler the client
   * throws and takes the whole runner down; so a failure is logged and the
   * query subscribed to again shortly.
   */
  const subscriptions = new Set<() => void>();
  let subscriptionsStopped = false;
  const watch = <Query extends FunctionReference<"query">>(
    query: Query,
    args: FunctionArgs<Query>,
    onResult: (result: FunctionReturnType<Query>) => void,
  ) => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;
    const subscribe = () => {
      if (subscriptionsStopped) return;
      unsubscribe = client.onUpdate(query, args, onResult, (error) => {
        console.error(red(`  ${getFunctionName(query)} failed: ${message(error)}; trying again shortly.`));
        unsubscribe?.();
        if (/runner token is not valid/i.test(message(error))) machineHost.stop();
        if (!subscriptionsStopped) retry = setTimeout(subscribe, 5_000);
      });
    };
    subscriptions.add(() => { clearTimeout(retry); unsubscribe?.(); });
    subscribe();
  };

  watch(api.machines.queued, { token }, requests => machineHost.accept(requests));

  // Without a terminal, stdin may already be closed and would read as "no"; ask only the dashboard then.
  const terminal = process.stdin.isTTY ? rl : null;

  // --- Engines ---------------------------------------------------------------

  const engines = createEngines({
    warn: (line) => console.log(yellow(`  ${line}`)),
    // A key from Settings → Engines an engine needs on this computer (Antigravity's Gemini API key).
    secret: async (name) => name === "GEMINI_API_KEY" ? (await client.query(api.engines.secret, { token, name })) ?? undefined : undefined,
  });
  // However the runner ends (stopped, a crash, its console closed), the agents it started end with it.
  process.on("exit", () => { for (const engine of engines.values()) engine.kill(); });
  /** What each engine's last probe found. */
  const statuses = new Map<EngineKind, EngineStatus>();
  /** Engines with an update from Settings taken on (handleUpdate): no new turn starts on them here until it is done. */
  const updating = new Set<EngineKind>();
  /** Engines whose CLI is being replaced right now: not looked at, so nothing starts the old one or a half-installed one meanwhile. */
  const replacing = new Set<EngineKind>();
  /** When Perry last finished updating each engine's CLI: its own writes are not a change from outside (cli-watch.ts). */
  const updatedAt = new Map<EngineKind, number>();
  /** Quick turns (the reviewer, chat names) running, by engine: an update waits for them as for a reply. */
  const quickRunning = new Map<EngineKind, number>();
  /** The engine of a turn being claimed (pumpTurns), not yet among those running: an update waits for it too. */
  let claiming: EngineKind | null = null;
  const probeEngines = async () => {
    const found = await Promise.all([...engines.values()].map((engine) => {
      const kept = replacing.has(engine.kind) ? statuses.get(engine.kind) : undefined;
      if (kept) return Promise.resolve(kept);
      return engine.status()
        .catch((error): EngineStatus => ({ kind: engine.kind, installed: false, signedIn: false, auth: {}, models: [], error: message(error) }))
        // With the newest release known and the command that updates it; never waiting to look it up.
        .then(withVersions)
        // Whether chats with other people may run on it (runner/engine.ts): the server sends them only to those that can.
        .then((status): EngineStatus => ({ ...status, images: engine.capabilities.images, audio: engine.capabilities.audio, guestLockdown: engine.capabilities.guestLockdown }))
        // Its desktop app, found by a file check (runner/apps.ts).
        .then((status): EngineStatus => { const app = appOf(engine.kind); return app ? { ...status, app } : status; });
    }));
    for (const status of found) {
      // Said here once, when an engine is found too old for Perry; Settings says it until it is updated.
      const update = updateOf(status);
      const before = statuses.get(status.kind);
      if (update?.need === "required" && (!before || updateOf(before)?.need !== "required")) console.log(yellow(`  ${refusal(ENGINE_LABELS[status.kind], update)}`));
      statuses.set(status.kind, status);
    }
    // Where each installed CLI is now, watched for a change outside Perry (cli-watch.ts), whether or not the report gets through.
    for (const engine of engines.values()) {
      const status = statuses.get(engine.kind);
      const where = status?.installed || status?.version ? engine.where?.() : undefined;
      if (where) clis.follow(engine.kind, where); else clis.stop(engine.kind);
    }
    await client.mutation(api.engines.report, { token, engines: found });
    const said = JSON.stringify(found);
    engineLookEvery = said === engineLookSaid ? Math.min(engineLookEvery * 2, ENGINE_LOOK_MAX_MS) : CHECKIN_MS;
    engineLookSaid = said;
  };
  /** What the last look at the engines found, and how long until the heartbeat looks again (ENGINE_LOOK_MAX_MS). */
  let engineLookSaid = "";
  let engineLookEvery = CHECKIN_MS;
  let engineLookedAt = 0;
  /** An engine older than Perry works with, as its last probe found: it takes no turns until it is updated. */
  const tooOld = (kind: EngineKind) => {
    const status = statuses.get(kind);
    const update = status && updateOf(status);
    return update?.need === "required" ? update : undefined;
  };
  let probing: Promise<void> | null = null;
  /**
   * A CLI changed on disk outside Perry: that engine forgets its version and every engine is looked at now,
   * and at the next check-ins until they settle. Not while Perry updates it himself, which looks afterwards.
   */
  const clis = cliWatcher((kind) => {
    // Perry's own update looks afterwards itself, and its last writes can settle just after it.
    if (updating.has(kind) || replacing.has(kind) || Date.now() - (updatedAt.get(kind) ?? 0) < 10_000) return;
    engines.get(kind)?.forget?.();
    engineLookEvery = CHECKIN_MS;
    void refreshEngines(true);
  });
  process.on("exit", () => clis.close());
  /**
   * Report every engine's status. Probes never overlap: a heartbeat while one
   * runs shares it, and `fresh` (after a sign-in) waits for it and probes again.
   */
  const refreshEngines = async (fresh = false): Promise<void> => {
    while (probing) {
      const running = probing;
      if (!fresh) return running;
      await running.catch(() => {});
      fresh = false;
    }
    engineLookedAt = Date.now();
    probing = probeEngines()
      .catch((error) => { engineLookEvery = CHECKIN_MS; console.error(red(`  could not report the engines: ${message(error)}`)); })
      .finally(() => { probing = null; });
    return probing;
  };
  /** When each engine's plan limits were last read, those being read, and reads waiting their minute. */
  const limitsRead = new Map<EngineKind, number>();
  const readingLimits = new Map<EngineKind, Promise<void>>();
  const limitsLater = new Map<EngineKind, ReturnType<typeof setTimeout>>();
  /**
   * Read how much of an engine's plan is used and report it (convex/usage.ts):
   * every LIMITS_EVERY_MS while it is signed in, or now (`fresh`), for an
   * engine that can say. None of the plan is spent reading it.
   */
  const readLimits = (engine: Engine, fresh = false): Promise<void> => {
    const reading = readingLimits.get(engine.kind);
    if (reading) return reading;
    if (!engine.limits || !statuses.get(engine.kind)?.signedIn || replacing.has(engine.kind)) return Promise.resolve();
    if (!fresh && Date.now() - (limitsRead.get(engine.kind) ?? 0) < LIMITS_EVERY_MS) return Promise.resolve();
    limitsRead.set(engine.kind, Date.now());
    const done = (async () => {
      try {
        let limits;
        try {
          // A sign-in with none (an API key) is a reading too: it replaces what the account before it had.
          limits = await engine.limits!(fresh) ?? { windows: [], at: Date.now() };
        } catch (error) {
          console.log(dim(`  could not read ${engine.label}'s plan limits: ${message(error)}`));
          // Said on Settings → Engines too, which would otherwise wait for limits that are not coming (an expired sign-in).
          await client.mutation(api.usage.report, { token, engine: engine.kind, unread: { at: Date.now(), message: message(error) } }).catch(() => {});
          return;
        }
        // Read but not reported (the backend away): tried again on the next read, never shown as a failed read.
        await client.mutation(api.usage.report, { token, engine: engine.kind, limits })
          .catch((error) => console.log(dim(`  could not report ${engine.label}'s plan limits: ${message(error)}`)));
      } finally {
        readingLimits.delete(engine.kind);
      }
    })();
    readingLimits.set(engine.kind, done);
    return done;
  };
  /** After a turn, its engine's limits are read again: at once, or when a minute has passed since the last read. */
  const readLimitsSoon = (engine: Engine) => {
    if (!engine.limits || limitsLater.has(engine.kind)) return;
    const wait = Math.max(0, (limitsRead.get(engine.kind) ?? 0) + 60_000 - Date.now());
    limitsLater.set(engine.kind, setTimeout(() => {
      limitsLater.delete(engine.kind);
      void readLimits(engine, true);
    }, wait));
  };
  const readAllLimits = () => { for (const engine of engines.values()) void readLimits(engine); };
  /** Settings → Engines' refresh: every engine read now. The first answer is where things stand at start, not a request. */
  let refreshSeen: number | null | undefined;
  watch(api.usage.refreshAt, { token }, (at) => {
    if (refreshSeen !== undefined && at && at !== refreshSeen) {
      // Settings asked: the engines as they are now, and from here every check-in until they settle again.
      engineLookEvery = CHECKIN_MS;
      void refreshEngines(true);
      for (const engine of engines.values()) void readLimits(engine, true);
    }
    refreshSeen = at ?? null;
  });
  /** Which engines' plans have room for side work, as the server reads them (convex/routing.ts, rooms). */
  let rooms: Partial<Record<EngineKind, "room" | "low" | "out">> = {};
  watch(api.routing.rooms, { token }, (next) => { rooms = next ?? {}; });
  /** The owner's default engine, as the server has it; unset until chosen. */
  let defaultEngine: EngineKind | undefined;
  watch(api.engines.preferred, { token }, (engine) => { defaultEngine = engine ?? undefined; });
  /** The engine the owner chose for chats with other people, as the server has it; unset until chosen. */
  let guestEngine: EngineKind | undefined;
  watch(api.engines.guest, { token }, (engine) => { guestEngine = engine ?? undefined; });
  /**
   * An engine for quick side turns (the reviewer, chat names), only among the
   * ones the owner chose: the preferred one (the chat's), else their default
   * engine, else the one they chose for chats with other people, among those
   * that run them, are signed in, are not being updated and whose plan has
   * room; with none that has room, the same order among them, and its own
   * plan has the last word. None of them ready: no engine, and the side
   * turn is skipped rather than given to one the owner never chose.
   */
  /**
   * Engines that told a quick turn their plan's limit is reached, until when: passed over meanwhile, as an engine
   * the usage reports already say is out would be. One entry per engine, written over each time.
   */
  const spent = new Map<EngineKind, number>();
  const SPENT_MS = 60 * 60_000;
  const LIMIT = /\b(usage|weekly|daily|monthly|rate|5-hour|hourly) limit|hit (your|the) [\w -]*limit|quota|out of credits|insufficient (credits|balance)|purchase more credits/i;
  /**
   * The engines that may take a quick turn, best first, only among those the owner chose: those `preferred` names
   * (a chat's own engine, the one Settings → Meetings names), then the owner's default, then the engine for chats
   * with other people. Those with room come before those running low; one out of room, signed out, too old,
   * updating or spent is left out. None of them able: none, and the side turn is skipped rather than given to an
   * engine the owner never chose.
   */
  const quickEngines = (...preferred: Array<EngineKind | undefined>): Engine[] => {
    const ready = (engine?: Engine): engine is Engine => Boolean(engine?.quickTurn && engine.capabilities.quickTurns && statuses.get(engine.kind)?.signedIn
      && !tooOld(engine.kind) && !updating.has(engine.kind) && rooms[engine.kind] !== "out" && (spent.get(engine.kind) ?? 0) < Date.now()
      // An engine that runs one turn at a time (Cursor's tools.json is the running turn's) takes one: none while a chat
      // runs on it or is being claimed for it, nor while another quick turn, even one given up on, still runs there.
      && (engine.capabilities.concurrentTurns || (![...active.values()].some((turn) => turn.engine === engine) && claiming !== engine.kind && !quickBusy(engine))));
    const roomy = (engine: Engine) => (rooms[engine.kind] ?? "room") === "room";
    const chosen = [...preferred, defaultEngine, guestEngine].map((kind) => kind ? engines.get(kind) : undefined).filter(ready);
    return [...new Set([...chosen.filter(roomy), ...chosen])];
  };
  const quickEngine = (...preferred: Array<EngineKind | undefined>): Engine | undefined => quickEngines(...preferred)[0];
  /** Whether an engine picked earlier may still take a quick turn: asked right before each, as it may be updating or busy by now. */
  const stillQuick = (engine: Engine) => quickEngines(engine.kind).includes(engine);
  /** An engine's quick turn failed: when it was for want of plan, it is passed over for a while. */
  const quickFailed = (engine: Engine, error: unknown) => {
    if (LIMIT.test(message(error))) spent.set(engine.kind, Date.now() + SPENT_MS);
  };
  /** The quick tier's model and thinking level on an engine, from the models it offers (convex/lib/routing.ts). */
  const quickPick = (engine: Engine): { model?: string; effort?: string } => {
    const model = modelFor((statuses.get(engine.kind)?.models ?? []).map((item) => ({ ...item, engine: engine.kind })), engine.kind, "quick");
    const effort = effortFor(model, "quick");
    return { ...(model ? { model: model.id } : {}), ...(effort ? { effort } : {}) };
  };
  /** The standard tier's, for what is worth more than a quick answer: a call's write-up (convex/lib/routing.ts). */
  const standardPick = (engine: Engine): { model?: string; effort?: string } => {
    const { tier } = tierOf({ kind: "meeting" });
    const model = modelFor((statuses.get(engine.kind)?.models ?? []).map((item) => ({ ...item, engine: engine.kind })), engine.kind, tier);
    const effort = effortFor(model, tier);
    return { ...(model ? { model: model.id } : {}), ...(effort ? { effort } : {}) };
  };
  /** Whether a quick turn runs on an engine: one counted here, or one the engine still runs after its caller gave up on it. */
  const quickBusy = (engine: Engine) => (quickRunning.get(engine.kind) ?? 0) > 0 || engine.quickBusy?.() === true;
  /** A quick turn on an engine, counted while it runs. */
  const quickly = async <T,>(engine: Engine | undefined, work: () => Promise<T>): Promise<T> => {
    if (!engine) return work();
    quickRunning.set(engine.kind, (quickRunning.get(engine.kind) ?? 0) + 1);
    try { return await work(); }
    finally {
      quickRunning.set(engine.kind, (quickRunning.get(engine.kind) ?? 1) - 1);
      // A chat may have waited for it on an engine that runs one turn at a time: once the engine is free (a quick turn
      // given up on included), the queue is looked at again rather than at its next change.
      if (!engine.capabilities.concurrentTurns) void (engine.whenQuickIdle?.() ?? Promise.resolve()).then(() => { if (!quickBusy(engine)) void pumpTurns(); });
    }
  };
  /** Until when each running turn may go past its limits, by turn: the agent asked (take_longer). */
  let patience: Record<string, number> = {};
  /**
   * The turn watchdog. A turn quiet for `idleMs` (unset: never), or running
   * past `maxMs`, is interrupted, and if it has not ended KILL_GRACE_MS later,
   * or never started, it is ended with `end` (by default its engine, process
   * group and all, which fails what it was doing). `active()` says it did
   * something; while `patient()` is in the future, or it is `waiting()` for
   * the owner's answer, it runs on, and the idle time after it starts afresh.
   */
  const watchdog = (
    engine: Engine, { idleMs, maxMs }: { idleMs?: number; maxMs: number }, handle: () => TurnHandle | undefined,
    { patient = () => 0, waiting = () => false, end = () => engine.kill() }: { patient?: () => number; waiting?: () => boolean; end?: () => void } = {},
  ) => {
    const started = Date.now();
    let lastActive = started;
    let grantedUntil = 0;
    let why: string | null = null;
    let errorCode: "idle_timeout" | "max_time" | undefined;
    let kill: ReturnType<typeof setTimeout> | undefined;
    const span = (ms: number) => ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`;
    const stop = (code: "idle_timeout" | "max_time", reason: string, log: string) => {
      why = reason;
      errorCode = code;
      const running = handle();
      console.log(yellow(`  ${engine.label} ${log}; stopping it`));
      if (running) void engine.interrupt(running).catch(() => {});
      kill = setTimeout(() => {
        console.log(yellow(`  ${engine.label} did not stop; ending it`));
        end();
      }, running ? KILL_GRACE_MS : 0);
    };
    const timer = setInterval(() => {
      if (why) return;
      const now = Date.now();
      const until = patient();
      if (until > now || waiting()) {
        grantedUntil = Math.max(grantedUntil, until);
        lastActive = now;
        return;
      }
      if (idleMs && now - lastActive > idleMs) stop("idle_timeout", `It went quiet for more than ${span(idleMs)}, so it was stopped.`, `was quiet for ${span(idleMs)}`);
      // Past the time it asked for, it still has the usual quiet allowance before the cap.
      else if (now > Math.max(started + maxMs, grantedUntil + (idleMs ?? 0))) stop("max_time", `It ran for more than ${span(grantedUntil ? now - started : maxMs)}, so it was stopped.`, `ran past ${span(maxMs)}`);
    }, WATCHDOG_TICK_MS);
    return {
      active: () => { lastActive = Date.now(); },
      expired: () => why !== null,
      why: () => why ?? "",
      code: () => errorCode,
      done: () => { clearInterval(timer); clearTimeout(kill); },
    };
  };

  // --- Approvals -------------------------------------------------------------

  type Request = {
    kind: "command" | "file" | "tool" | "permission";
    what: string;
    detail: string | null;
    cwd?: string;
    paths?: string[];
    /** The engine's proposed command prefix, which "Always allow" may remember instead of the exact command. */
    amendment?: string[];
    /** More for the reviewer to judge by than is worth storing, such as a diff. */
    evidence?: string;
  };

  /**
   * Whether something may run here. The hard deny list is checked before this
   * is called; Convex then applies the owner's saved rules and this runner's
   * policy, and says whether to run it, have the reviewer look, or ask.
   * `conversationId` is the chat that asked, whose access decides.
   */
  const approve = async (request: Request, conversationId?: Id<"conversations">, engine?: EngineKind, turnId?: Id<"codexTurns">): Promise<boolean> => {
    const cwd = request.cwd ? approvalPath(request.cwd) : undefined;
    const paths = request.paths?.map(path => approvalPath(path, request.cwd ? cwd : workdir));
    const pathsVerified = Boolean(paths?.length && paths.every(path => path !== undefined));
    const { id, next } = await client.mutation(api.approvals.request, {
      token,
      kind: request.kind,
      title: request.what,
      detail: request.detail ?? undefined,
      cwd: cwd ?? request.cwd,
      paths: pathsVerified ? paths as string[] : request.paths,
      cwdVerified: Boolean(cwd),
      pathsVerified,
      amendment: request.amendment,
      conversationId,
      turnId,
    });
    if (next === "run") {
      console.log(`${cyan("  allowed")} ${request.what}`);
      return true;
    }
    if (next === "review" && request.kind !== "tool" && request.kind !== "permission") {
      const kind = request.kind;
      // The chat's own engine reviews when it can, else the next able one; with none here that can, the owner is asked.
      const action = {
        kind,
        title: request.what,
        cwd: request.cwd,
        workdir,
        paths: request.paths,
        detail: [request.detail, request.evidence].filter(Boolean).join("\n\n") || undefined,
      };
      let verdict = await review(undefined, action);
      for (const reviewer of quickEngines(engine)) {
        if (!stillQuick(reviewer)) continue;
        verdict = await quickly(reviewer, () => review(reviewer, action, quickPick(reviewer)));
        if (verdict.verdict !== "error") break;
        quickFailed(reviewer, verdict.reason);
      }
      const run = await client.mutation(api.approvals.reviewed, { token, id, ...verdict });
      if (run) {
        console.log(`${cyan("  reviewed")} ${request.what} ${dim(`(${verdict.reason})`)}`);
        return true;
      }
      console.log(yellow(`\n  reviewer: ${verdict.verdict}. ${verdict.reason}`));
    }
    return await askOwner(id, request);
  };

  /**
   * The real control: the owner, deciding before anything runs here. The
   * request is asked in this terminal, the dashboard and on Telegram at once,
   * and whichever answers first wins. Unanswered, it is declined after
   * APPROVAL_TIMEOUT_MS.
   */
  const askOwner = async (id: Id<"approvals">, request: Request): Promise<boolean> => {
    console.log(`\n${bold("  Assistant wants to run:")}`);
    console.log(`    ${cyan(request.what)}`);
    if (request.cwd) {
      const where = relative(workdir, request.cwd);
      console.log(dim(`    in ${where === "" ? workdir : where}`));
    }
    if (request.detail) console.log(dim(request.detail.split("\n").map((l) => `    ${l}`).join("\n")));
    if (!terminal) console.log(dim("    approve or decline it in the dashboard or on Telegram"));

    return await new Promise<boolean>((resolve) => {
      let done = false;
      const abort = new AbortController();
      let unsubscribe = () => {};
      const settle = (approved: boolean, by: "terminal" | "elsewhere" | "timeout", always = false) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        unsubscribe();
        abort.abort();
        if (by !== "elsewhere") void client.mutation(api.approvals.settle, { token, id, approved, by, always }).catch(() => {});
        if (by !== "terminal") console.log(dim(by === "timeout" ? "  nobody answered; declined." : `  ${approved ? "approved" : "declined"} in the dashboard or on Telegram.`));
        resolve(approved);
      };
      const timer = setTimeout(() => settle(false, "timeout"), APPROVAL_TIMEOUT_MS);
      unsubscribe = client.onUpdate(api.approvals.decision, { token, id }, (status) => {
        // "auto": the chat was put on Full access while this waited.
        if (status === "approved" || status === "auto" || status === "declined" || status === "expired") settle(status === "approved" || status === "auto", "elsewhere");
      }, (error) => console.error(red(`  could not follow the dashboard's answer: ${message(error)}`)));
      terminal?.question(`  ${bold("run it?")} [y/N/a = always] `, { signal: abort.signal })
        .then((answer) => {
          const choice = answer.trim().toLowerCase();
          settle(["y", "yes", "a", "always"].includes(choice), "terminal", ["a", "always"].includes(choice));
        })
        .catch(() => {});
    });
  };

  /**
   * An engine asks before acting. The deny list goes first, then approve():
   * the answer is the id of the engine's own option to allow once or decline,
   * never one that allows for the rest of the session.
   */
  const answer = async (request: EngineRequest, conversationId: Id<"conversations">, engine: EngineKind, turnId: Id<"codexTurns">, access?: Access): Promise<string> => {
    const { detail } = request;
    if (request.type === "exec_command_approval") {
      const command = detail.command ?? "command";
      const approved = !denied(command) && await approve({
        kind: "command",
        what: command,
        detail: detail.reason ?? null,
        cwd: detail.cwd,
        amendment: detail.proposedPrefix,
      }, conversationId, engine, turnId);
      return optionOf(request, approved ? "accept" : "decline");
    }
    if (request.type === "file_change_approval") {
      const changes = detail.changes ?? [];
      const paths = changes.map((change) => change.path);
      const listed = changes.map((change) => `${change.kind ?? "change"} ${change.path}`).join("\n");
      const approved = await approve({
        kind: "file",
        what: paths.length === 1 ? `change ${paths[0]}` : paths.length ? `change ${paths.length} files` : "file change",
        detail: [detail.reason, listed].filter(Boolean).join("\n") || null,
        paths,
        evidence: changes.map((change) => change.diff ?? "").join("\n").slice(0, 6000) || undefined,
      }, conversationId, engine, turnId);
      return optionOf(request, approved ? "accept" : "decline");
    }
    if (request.type === "tool_user_input") {
      const approved = await approve({
        kind: "tool",
        what: `Confirm request from ${detail.server ?? "an external tool"}`,
        detail: detail.message ?? "This tool is waiting for your confirmation.",
      }, conversationId, engine, turnId);
      return optionOf(request, approved ? "accept" : "decline");
    }
    if (request.type === "permission_approval") {
      // Ask/Auto must display the complete scope. Full already authorizes the
      // turn and can record a larger scope without using the phone prompt.
      const scope = detail.permissionSummary;
      const limit = access === "full" ? 64_000 : 800;
      if (!scope || scope.length > limit) return optionOf(request, "decline");
      const reason = detail.reason?.slice(0, Math.max(0, limit - scope.length - 2));
      const approved = await approve({
        kind: "permission",
        what: "Grant additional computer access for this turn",
        detail: [scope, reason].filter(Boolean).join("\n\n"),
        cwd: detail.cwd,
      }, conversationId, engine, turnId);
      return optionOf(request, approved ? "accept" : "decline");
    }
    return optionOf(request, "decline");
  };

  const checkInAndShare = async () => { await checkIn(); };
  await client.mutation(api.engines.recoverAuth, { token });
  await client.mutation(api.engineUpdates.recover, { token });
  await refreshEngines();
  readAllLimits();
  mkdirSync(TURN_RESULTS, { recursive: true });
  const resultPath = (id: string) => join(TURN_RESULTS, `${id}.json`);
  const savedResult = (id: string): TurnRecord | null => {
    try { return JSON.parse(readFileSync(resultPath(id), "utf8")); }
    catch { return null; }
  };
  const saveResult = (id: string, result: TurnRecord) => {
    const target = resultPath(id);
    const temporary = `${target}.tmp`;
    writeFileSync(temporary, JSON.stringify(result), { encoding: "utf8", mode: 0o600 });
    renameSync(temporary, target);
    console.log(dim(`  saved turn ${id}`));
  };
  // Process-local engine outcomes survive uncertain acknowledgement and final-result retries.
  const steered = new Map<string, { turnId: string; delivery: SteerDelivery }>();
  const settleSteers = async (turnId: string) => {
    await Promise.all([...steered.values()].filter((steer) => steer.turnId === turnId).map((steer) => steer.delivery.settle()));
  };
  const clearSteers = (turnId: string) => {
    for (const [id, steer] of steered) if (steer.turnId === turnId) steered.delete(id);
  };
  const recoverTurns = async (markIncomplete: boolean) => {
    const running = await client.query(api.codex.runningTurns, { token });
    const runningIds = new Set<string>(running.map((job) => job._id));
    for (const [id, steer] of steered) {
      if (!active.has(steer.turnId) && !runningIds.has(steer.turnId)) steered.delete(id);
    }
    for (const job of running) {
      const result = savedResult(job._id);
      if (result || markIncomplete) {
        // Do not let finishTurn queue a steer the engine already accepted but has not acknowledged.
        try { await settleSteers(job._id); }
        catch (error) {
          console.error(red(`  A steer acknowledgement is still pending; keeping its saved result for retry: ${message(error)}`));
          continue;
        }
        await client.mutation(api.codex.finishTurn, {
          token, id: job._id,
          ...(result ?? { errorCode: "restarted" as const, error: "Perry restarted during this reply, so it ended early. Send the message again to finish it." }),
        });
        clearSteers(job._id);
      }
    }
  };
  await recoverTurns(true);
  // The server rewrites runner.json when it connects this computer anew (a first start on the local
  // backend, say); a runner still holding the old address starts over, and perry run starts it again.
  const configWatch = setInterval(() => {
    const now = readRunnerConfig();
    if (now.url && now.token && (now.url !== url || now.token !== token)) {
      console.log(dim("  This computer's connection changed; restarting to use it."));
      process.exit(0);
    }
  }, 30_000);
  configWatch.unref?.();

  const heartbeat = setInterval(() => {
    void checkInAndShare();
    // Half a check-in of slack, so a look due at the next tick is not put off a whole interval by timer drift.
    if (Date.now() - engineLookedAt >= engineLookEvery - CHECKIN_MS / 2) void refreshEngines().then(readAllLimits);
    else readAllLimits();
    void recoverTurns(false).catch((error) => console.error(red(`  turn delivery retry failed: ${message(error)}`)));
    void keepWarm().catch((error) => console.error(red(`  Could not check the sessions kept between turns: ${message(error)}`)));
  }, CHECKIN_MS);
  console.log(green("  connected.\n"));

  /** Sign-ins under way, by engine, to hand a pasted code to (the entry goes when its sign-in ends). */
  const signingIn = new Map<EngineKind, { id: number; flow: LoginFlow }>();
  /** Sign an engine in or out, as asked in Settings, saying what the owner must do meanwhile. */
  const handleAuth = async (request: { engine: EngineKind; id: number; kind: "login" | "logout"; method?: string }) => {
    const claimed = await client.mutation(api.engines.claimAuth, { token, engine: request.engine, id: request.id });
    if (!claimed) return;
    const update = (payload: Omit<FunctionArgs<typeof api.engines.updateAuth>, "token" | "engine" | "id">) =>
      client.mutation(api.engines.updateAuth, { token, engine: request.engine, id: request.id, ...payload });
    try {
      const engine = engines.get(request.engine);
      if (!engine) throw new Error(`${ENGINE_LABELS[request.engine]} is not on this computer's runner yet. Update Perry here.`);
      // Its CLI may be half replaced, and its processes are ended as it is.
      if (updating.has(request.engine)) throw new Error(`${engine.label} is being updated on this computer. Sign in once that's done`);
      if (request.kind === "logout") {
        await engine.logout();
      } else {
        const flow = await engine.login(request.method);
        // A sign-in can fail before it is awaited below (a bad download, say); unhandled, that would end the runner.
        flow.done.catch(() => {});
        signingIn.set(request.engine, { id: request.id, flow });
        if (flow.interaction) await update({ status: "running", interaction: flow.interaction });
        await flow.done;
      }
      await refreshEngines(true);
      // Another account may have signed in: its limits, not the last one's.
      if (request.kind === "login") void readLimits(engine, true);
      await update({ status: "done" });
    } catch (error) {
      await update({ status: "error", error: message(error) });
      await refreshEngines(true);
    } finally {
      if (signingIn.get(request.engine)?.id === request.id) signingIn.delete(request.engine);
    }
  };

  // A code the owner pasted for a sign-in that waits for one goes to that engine's own CLI and nowhere else.
  watch(api.engines.authCodes, { token }, (waiting) => {
    for (const { engine, id } of waiting ?? []) {
      const current = signingIn.get(engine);
      if (current?.id !== id || !current.flow.submitCode) continue;
      void client.mutation(api.engines.takeAuthCode, { token, engine, id })
        .then((code) => { if (code) current.flow.submitCode?.(code); })
        .catch((error) => console.error(red(`  could not take the sign-in code: ${message(error)}`)));
    }
  });

  watch(api.engines.queuedAuth, { token }, (requests) => {
    for (const request of requests ?? []) void handleAuth(request);
  });

  const upload = async (turnId: Id<"codexTurns">, bytes: Buffer<ArrayBuffer>, contentType: string) => {
    const uploadUrl = await client.mutation(api.codex.mediaUploadUrl, { token, id: turnId });
    const response = await fetch(client.resolve(uploadUrl), { method: "POST", headers: { "Content-Type": contentType }, body: bytes });
    if (!response.ok) throw new Error(`upload failed (${response.status})`);
    const { storageId } = await response.json() as { storageId: Id<"_storage"> };
    return storageId;
  };

  // Generated images and shared files stay where they are on this machine, and
  // web chats serve them from there. Telegram needs the bytes, so for a
  // Telegram chat both are uploaded to the backend too.
  // Keep a backend copy so files remain reachable from other computers.
  const keepMedia = async (turnId: Id<"codexTurns">, channel: "web" | "telegram" | "whatsapp", images: GeneratedImage[] = []) => {
    const media: NonNullable<TurnRecord["media"]> = [];
    for (const image of images) {
      try {
        const bytes = image.path ? await readFile(image.path) : Buffer.from(image.base64 ?? "", "base64");
        media.push({ storageId: await upload(turnId, bytes, "image/png"), fileName: `${image.id}.png`, contentType: "image/png" });
      } catch (error) {
        console.error(red(`  Could not keep a generated image: ${message(error)}`));
      }
    }
    const shared = await client.query(api.codex.sharedFiles, { token, id: turnId }).catch(() => []);
    for (const file of shared) {
      try {
        if ((await stat(file.localPath)).size > SHARED_UPLOAD_LIMIT) {
          console.log(dim(`  ${file.fileName} exceeds the shared-file upload limit; it stays on this computer`));
          continue;
        }
        const storageId = await upload(turnId, await readFile(file.localPath), file.contentType);
        media.push({ storageId, localPath: file.localPath, fileName: file.fileName, contentType: file.contentType });
      } catch (error) {
        console.error(red(`  Could not keep a backend copy of ${file.fileName}: ${message(error)}`));
      }
    }
    return media;
  };

  // Attachments stored in the cloud (a Telegram photo, say) are fetched into the
  // uploads folder first, so the engine reads every attachment from this disk.
  const localise = async (attachments: NonNullable<Doc<"codexTurns">["attachments"]> = []) => Promise.all(attachments.map(async (attachment) => {
    if (!attachment.url) return attachment;
    let localPath: string | undefined;
    try {
      const signal = AbortSignal.timeout(90_000);
      // Perry's own files go with this computer's token; a stored file's signed address runs out, the token does not.
      const own = attachment.url.startsWith("/api/runner/files/") || attachment.url.startsWith("/api/backend/storage/");
      const response = await fetch(client.resolve(attachment.url), { signal, ...(own ? { headers: { authorization: `Bearer ${token}` } } : {}) });
      if (!response.ok) throw new Error(`download failed (${response.status})`);
      if (Number(response.headers.get("content-length")) > FILE_TRANSFER_LIMIT) throw new Error("Attachment exceeds Perry's 128 MB transfer limit.");
      if (!response.body) throw new Error("Attachment was empty.");
      const extension = extname(attachment.fileName).toLowerCase().replace(/[^.a-z0-9]/g, "");
      localPath = join(PATHS.uploads, `${randomUUID()}${extension}`);
      await mkdir(PATHS.uploads, { recursive: true });
      let size = 0;
      const limit = new Transform({ transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > FILE_TRANSFER_LIMIT) done(new Error("Attachment exceeds Perry's 128 MB transfer limit."));
        else done(null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>), limit, createWriteStream(localPath, { flags: "wx" }), { signal });
      return { ...attachment, localPath };
    } catch (error) {
      if (localPath) await rm(localPath, { force: true });
      throw new Error(`Could not fetch ${attachment.fileName}: ${message(error)}`);
    }
  }));

  /** Where a chat with someone else runs: an empty folder, so nothing of the owner's is at hand. */
  const guestDir = () => { mkdirSync(PATHS.guest, { recursive: true }); return PATHS.guest; };

  /**
   * A message's files as its engine can read them (readable.ts): a PDF's pages as pictures and its
   * text, an Office file's text, made in the folder the turn reads from. Someone else's turn has no
   * files or shell to open the original with, so it gets what was made in its place, under names
   * defused like their words; the owner's keeps the file too.
   */
  const prepared = async (attachments: Doc<"codexTurns">["attachments"], guest?: boolean) =>
    await readable(await localise(attachments), guest ? guestDir() : PATHS.uploads, { guest });

  /** The message, with what is inside its files after it. */
  const withText = (asked: { prompt: string; skills?: NamedSkill[] }, text: string) => text ? { ...asked, prompt: `${asked.prompt}

${text}` } : asked;

  /**
   * The skills a message of the owner's names ("$weekly-review", from the web
   * app, Telegram or WhatsApp alike), for its engine: as input of their own
   * where it takes them, else named after the message with where each
   * SKILL.md is. Someone else's message names none of the owner's skills, and
   * its mentions are defused, so the engine finds none by itself either (#163).
   */
  const withSkills = (engine: Engine, prompt: string, guest?: boolean): { prompt: string; skills?: NamedSkill[] } => {
    if (guest) return { prompt: defuse(prompt) };
    const skills = skillsNamedIn(prompt);
    if (!skills.length) return { prompt };
    console.log(dim(`  using ${skills.map((skill) => `$${skill.name}`).join(", ")}`));
    return engine.capabilities.skills ? { prompt, skills } : { prompt: `${prompt}\n\n${skillNote(skills)}` };
  };

  /**
   * Perry's tools for a turn: over HTTP with this runner's token, or through
   * the stdio bridge. They name the chat and its grant, not the turn, so they
   * are the same for each of the chat's turns, and a session its engine keeps
   * between them is used again as it is (grantFor). The server serves the
   * grant only while one of the chat's turns runs here (codex.mcpAccess).
   */
  const toolsFor = (mcpUrl: string | undefined, chat: string, grant: string): PerryTools | undefined => {
    if (!mcpUrl) return undefined;
    const address = client.resolve(mcpUrl);
    return {
      name: "assistant",
      http: { url: address, headers: { Authorization: `Bearer ${token}`, "X-Perry-Chat": chat, "X-Perry-Grant": grant } },
      stdio: { command: process.execPath, args: [MCP_BRIDGE], env: { ...asNode(), PERRY_MCP_URL: address, PERRY_MCP_TOKEN: token, PERRY_MCP_CHAT: chat, PERRY_MCP_GRANT: grant } },
      chat,
      grant,
    };
  };
  /** The grant to claim a chat's turn with: the one its engine's kept session has, or a new one. */
  const grantFor = (engine: Engine | undefined, chat: string): string =>
    engine?.warm?.().find((session) => session.chat === chat)?.grant ?? randomBytes(32).toString("hex");

  /**
   * The engine sessions kept between turns whose chat is gone (deleted, moved
   * to another computer, started afresh) end; so do all of them once this
   * computer is removed from Perry. Their grants already reach nothing.
   */
  const keepWarm = async () => {
    const sessions = [...engines.values()].flatMap((engine) => (engine.warm?.() ?? []).map(({ chat, cursor }) => ({ chat, engine: engine.kind, cursor })));
    if (!sessions.length) return;
    let kept: Set<string>;
    try { kept = new Set(await client.query(api.mcp.keptSessions, { token, sessions })); }
    catch (error) {
      if (!/runner token is not valid/i.test(message(error))) return;
      kept = new Set();
    }
    for (const engine of engines.values()) engine.closeWarm?.((cursor) => kept.has(cursor));
  };

  /**
   * A long session compacted while its chat is idle (PERRY_IDLE_COMPACT_MIN
   * after the chat's last turn, under the engines' prompt caches' five
   * minutes, and under the 3 a Claude `claude` waits before closing, which it needs to do this), so the owner's next message neither waits for a compaction nor
   * has the whole session read back in. Never while a turn of the chat runs or
   * waits, here or not yet here (idleCompaction "begin"); a turn that comes
   * meanwhile stops it (the engine's idleCompact). One timer per chat, replaced
   * by its next turn's.
   */
  const IDLE_COMPACT_MS = (Number(process.env.PERRY_IDLE_COMPACT_MIN) || 2) * 60_000;
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const notIdle = (chat: string) => {
    clearTimeout(idleTimers.get(chat));
    idleTimers.delete(chat);
  };
  const compactWhenIdle = (chat: string, engine: Engine, cursor: string) => {
    if (!engine.idleCompact) return;
    notIdle(chat);
    const timer = setTimeout(() => {
      idleTimers.delete(chat);
      void compactIdle(chat, engine, cursor).catch((error) => console.error(red(`  Could not compact an idle chat: ${message(error)}`)));
    }, IDLE_COMPACT_MS);
    timer.unref?.();
    idleTimers.set(chat, timer);
  };
  const compactIdle = async (chat: string, engine: Engine, cursor: string) => {
    if ([...active.values()].some((turn) => turn.conversationId === chat) || turnQueue.some((turn) => turn.conversationId === chat)) return;
    const session = { chat, engine: engine.kind, cursor };
    if (!await client.mutation(api.mcp.idleCompaction, { token, session, phase: "begin" })) return;
    const outcome = await engine.idleCompact!(cursor);
    if (outcome === "skipped") return;
    console.log(dim(outcome === "compacted" ? `  compacted an idle chat's ${engine.label} session` : `  stopped compacting an idle chat's ${engine.label} session for its new message`));
    if (outcome === "compacted") await client.mutation(api.mcp.idleCompaction, { token, session, phase: "done" });
  };

  /** Compact a chat's session the way its engine can: a command it takes as a prompt runs on the chat's model. */
  const compact = async (engine: Engine, cursor: string, access: Doc<"codexTurns">["access"], model?: string, guest?: boolean) => {
    const how = engine.capabilities.compaction;
    // A chat with someone else's session is compacted where it runs, locked down as its turns are.
    const cwd = guest ? guestDir() : workdir;
    if (how.type === "native" && engine.compact) return await engine.compact(cursor, cwd, { model, access: access ?? "supervised", ...(guest ? { guest: true } : {}) });
    if (how.type === "slash-command") {
      const done = await engine.runTurn(
        { resumeCursor: cursor, instructions: "", prompt: how.command, attachments: [], cwd, model, access: access ?? "supervised", ...(guest ? { guest: true } : {}) },
        { onSession: async () => {}, onRequest: async (request) => optionOf(request, "decline") },
      );
      if (done.state !== "completed") throw new Error(done.error ?? `${engine.label} did not compact.`);
      return;
    }
    throw new Error(`${engine.label} cannot compact a chat.`);
  };

  /**
   * The turns running now, by turn, from the claim until the result is
   * delivered. Chats, jobs and background tasks run side by side, up to
   * MAX_TURNS at once, so a reply does not wait for the heartbeat or a task.
   * A chat's own turns still run one after another (the server claims one per
   * chat), and an engine that cannot run several (capabilities.concurrentTurns)
   * runs one of its turns at a time.
   */
  type Active = {
    jobId: Id<"codexTurns">;
    conversationId: Id<"conversations">;
    /** Held while engine work is starting/running, released before result delivery. */
    engine: Engine | undefined;
    /** The engine's handle, while the turn runs there. */
    handle?: TurnHandle;
    /** Approvals being waited on: a turn waiting for the owner is not stuck. */
    asking: number;
    /** The access the engine was last given for the turn. */
    access?: Access;
    /** Stop waiting for the turn, which its engine may still be running. */
    abandon?: () => void;
    /** Stop's grace timer belongs to this turn and is cleared when it ends. */
    stopTimer?: ReturnType<typeof setTimeout>;
    /** A chat with someone else, whose messages name none of the owner's skills. */
    guest?: boolean;
  };
  let turnQueue: Doc<"codexTurns">[] = [];
  // The turns the owner asked to stop, those being stopped, and those whose engine had to be ended for it.
  let stopRequested = new Set<string>();
  const stopping = new Set<string>();
  const endedOnStop = new Set<string>();
  /**
   * End a turn that will not stop. Its engine is ended, process group and all,
   * when no other turn runs on it; otherwise the turn is given up on, and the
   * other turns go on.
   */
  const endTurn = (jobId: string) => {
    const turn = active.get(jobId);
    if (!turn?.engine) return;
    const shared = [...active.values()].some((other) => other.jobId !== jobId && other.engine === turn.engine);
    if (shared && turn.abandon) turn.abandon();
    else turn.engine.kill();
  };
  const interruptIfAsked = () => {
    for (const turn of active.values()) {
      const { jobId, engine, handle } = turn;
      if (!engine || !handle || !stopRequested.has(jobId) || stopping.has(jobId)) continue;
      stopping.add(jobId);
      console.log(yellow(`  stopping the ${engine.label} turn, as asked`));
      void engine.interrupt(handle).catch((error) => console.error(red(`  Could not stop the ${engine.label} turn: ${message(error)}`)));
      // An engine too stuck to hear it is ended, as the watchdog does, and the turn counts as stopped.
      turn.stopTimer = setTimeout(() => {
        turn.stopTimer = undefined;
        if (!active.get(jobId)?.handle) return;
        console.log(yellow(`  ${engine.label} did not stop; ending it`));
        endedOnStop.add(jobId);
        endTurn(jobId);
      }, KILL_GRACE_MS);
    }
  };
  /**
   * The owner changed a running turn's access: tell its engine, which acts on
   * it from the turn's next step. Approvals follow the new access regardless.
   */
  let accessNow: Record<string, Access> = {};
  const applyAccess = () => {
    for (const turn of active.values()) {
      const wanted = accessNow[turn.jobId];
      const { engine, handle } = turn;
      if (!wanted || wanted === turn.access || !engine || !handle) continue;
      turn.access = wanted;
      console.log(dim(`  this chat is on ${ACCESS_LABELS[wanted]} now; the ${engine.label} turn follows it from its next step`));
      void engine.setAccess?.(handle, wanted).catch((error) => console.error(red(`  Could not change the ${engine.label} turn's access: ${message(error)}`)));
    }
  };
  // Messages the owner sent while a turn runs, and those already handed to its engine, by steer.
  let pendingSteers: Array<{ _id: Id<"codexSteers">; turnId: Id<"codexTurns">; prompt: string; attachments?: Doc<"codexTurns">["attachments"] }> = [];
  /**
   * Hand each new message for a running turn to its engine, then tell Convex
   * whether it took it. One it refused ("no active turn to steer", a turn id
   * mismatch), or an engine that takes one message at a time, is queued as a
   * turn of its own there.
   */
  const steerIfAsked = () => {
    for (const steer of pendingSteers) {
      const turn = active.get(steer.turnId);
      if (!turn?.engine || !turn.handle || stopRequested.has(steer.turnId) || stopping.has(steer.turnId) || steered.has(steer._id)) continue;
      const { engine, handle } = turn;
      const delivery = createSteerDelivery(async () => {
        const read = await steerRunningTurn(engine, handle, async () => {
          const files = await prepared(steer.attachments, turn.guest);
          if (stopRequested.has(steer.turnId) || stopping.has(steer.turnId)) throw new Error("The reply was stopped before this message could join it.");
          return { ...withText(withSkills(engine, steer.prompt, turn.guest), files.text), attachments: files.attachments };
        });
        console.log(dim(`  steered the ${engine.label} turn with a new message`));
        return read;
      }, async (outcome) => {
        await client.mutation(api.codex.ackSteer, { token, id: steer._id, ...outcome });
      });
      steered.set(steer._id, { turnId: steer.turnId, delivery });
      void delivery.settle().catch((error) => console.error(red(`  Could not report a steer; its outcome is retained for retry: ${message(error)}`)));
    }
  };

  /** Run a claimed turn on its engine, or deliver the result a runner saved before it stopped. */
  const runJob = async (job: NonNullable<FunctionReturnType<typeof api.codex.claimTurn>>, turn: Active) => {
    const releaseEngine = () => {
      turn.engine = undefined;
      clearTimeout(turn.stopTimer);
      turn.stopTimer = undefined;
      turn.handle = undefined;
      turn.abandon = undefined;
    };
    let result = savedResult(job._id);
    if (result) releaseEngine();
    if (!result) {
      // Send acknowledged deltas; the first words go at once, later flushes adapt.
      let latest = "";
      const stream = createReplyStream((packet) => client.mutation(api.turnStreams.append, { token, id: job._id, ...packet }));
      let streamStarted = false;
      let streamClosed = false;
      let streamTimer: ReturnType<typeof setTimeout> | null = null;
      const trace = new TurnTrace();
      // One report at a time: one still on its way when the turn ends would arrive after it, and be dropped.
      let reporting = Promise.resolve();
      const report = () => (reporting = reporting.then(async () => {
        const changes = trace.take();
        if (!changes) return;
        await client.mutation(api.codex.traceTurn, { token, id: job._id, ...changes }).catch(() => trace.retry(changes));
      }));
      const flush = () => {
        streamTimer = null;
        void report();
        void stream.flush().catch(() => {}); // The next flush retries unacknowledged text.
      };
      const schedule = () => {
        if (!streamStarted && latest) {
          streamStarted = true;
          if (streamTimer) clearTimeout(streamTimer);
          flush();
        } else streamTimer ??= setTimeout(flush, streamFlushMs(latest.length));
      };
      const kind = job.engine;
      const engine = engines.get(kind);
      // What the run records: the engine and model, the effort sent, and full access when it was.
      const label = runLabel(job.requestedModel, job.requestedEffort, job.access, kind);
      if (job.access === "full" && job.kind !== "compact") {
        console.log(yellow(`  full access: this turn runs without the sandbox, and nothing waits for you`));
      } else if (job.access === "auto" && job.kind !== "compact") {
        console.log(dim("  auto: each command is reviewed before it runs; risky ones wait for you"));
      }
      // Given up on (endTurn), a turn ends here while its engine goes on with the others.
      const givenUp = new Promise<never>((_, reject) => {
        turn.abandon = () => reject(new Error(`${engine?.label ?? "The engine"} did not stop, so Perry stopped waiting for it.`));
      });
      givenUp.catch(() => {});
      const unlessGivenUp = <T,>(work: Promise<T>) => {
        work.catch(() => {});
        return Promise.race([work, givenUp]);
      };
      let dog: ReturnType<typeof watchdog> | undefined;
      try {
        if (!engine) throw new Error(`${ENGINE_LABELS[kind]} is not on this computer's runner. Update Perry here, or pick another engine's model.`);
        // Refused before it starts, rather than failing half-way in ways an old CLI would.
        const update = tooOld(kind);
        if (update) throw Object.assign(new Error(refusal(engine.label, update)), { errorCode: "engine_old" });
        // Someone else's words never reach an engine that cannot be locked down for them, whatever the server asked.
        if ((job.guest || job.preparation) && !engine.capabilities.guestLockdown) throw new Error(`${engine.label} cannot disable native tools for this ${job.preparation ? "autonomous preparation" : "guest chat"}. Use Codex or Claude Code for this work.`);
        // Stopped between its claim and its start (/stop, or Perry paused): it never reaches the engine.
        if (stopRequested.has(job._id)) {
          console.log(yellow("  stopped before it started, as asked"));
          result = { stopped: true, model: label };
        } else if (job.kind === "compact") {
          if (!job.resumeCursor) throw new Error("This chat has no session to compact yet.");
          console.log(dim(`  compacting a chat's ${engine.label} session`));
          dog = watchdog(engine, { maxMs: COMPACT_TIMEOUT_MS }, () => undefined, { end: () => endTurn(job._id) });
          await unlessGivenUp(compact(engine, job.resumeCursor, job.access, job.requestedModel, job.guest || job.preparation)).finally(() => { dog?.done(); releaseEngine(); });
          result = { response: "Compacted.", compacted: true, model: runLabel(undefined, undefined, undefined, kind) };
        } else {
          const files = await prepared(job.attachments, job.guest || job.preparation);
          // Until when the engine waits to try the turn again (onRetry): the watchdog lets it, as it does take_longer.
          let retryingUntil = 0;
          const sink: TurnSink = {
            // Defused for someone else's turn, like the history it is sent with (below).
            onHistory: async () => {
              const history = (await client.query(api.codex.sessionHistory, { token, id: job._id })) ?? undefined;
              return job.guest && history ? defuse(history) : history;
            },
            onSession: (cursor, replaces) => client.mutation(api.codex.setResume, { token, id: job._id, cursor, ...(replaces ? { replaces } : {}) }),
            onAgents: (agents) => {
              void client.mutation(api.codex.agentProgress, { token, id: job._id, agents })
                .catch((error) => console.error(`Could not save agent progress: ${String(error)}`));
            },
            onStarted: (handle) => {
              dog?.active();
              turn.handle = handle;
              void client.mutation(api.codex.setCodexTurn, { token, id: job._id, codexTurnId: handle.turnId }).catch(() => {});
              interruptIfAsked();
              steerIfAsked();
              applyAccess();
            },
            onEvent: (event) => {
              if (streamClosed) return;
              dog?.active();
              if (event.type === "text") {
                if (event.stream !== "assistant") return;
                trace.text(event.itemId, event.text, Date.now());
                latest = event.text;
                stream.update(latest);
                schedule();
              } else if (event.type === "progress") {
                trace.progress(event.itemId, event.text, event.atMs);
                schedule();
              } else if (event.type === "item") {
                if (trace.item(event.phase, event.item, event.atMs)) schedule();
              } else if (event.state !== "unavailable") {
                trace.addUsage(event.usage, event.contextWindow);
                schedule();
              }
            },
            onRequest: (request) => {
              turn.asking += 1;
              return answer(request, job.conversationId, kind, job._id, turn.access).finally(() => { turn.asking -= 1; dog?.active(); });
            },
            onRetry: ({ attempt, waitMs, error }) => {
              dog?.active();
              retryingUntil = Date.now() + waitMs;
              console.log(yellow(`  ${engine.label} couldn't connect (${error.slice(0, 160)}); trying again in ${Math.round(waitMs / 1000)}s (retry ${attempt})`));
              // The chat hears once that the reply is coming later (issue #395).
              if (attempt === 1) void client.mutation(api.codex.noticeTurn, { token, id: job._id, notice: "unreachable" })
                .catch((error) => console.error(`Could not say the reply is delayed: ${message(error)}`));
            },
            onQuestions: async (nativeId, questions) => {
              turn.asking += 1;
              try {
                const id = await client.mutation(api.questions.request, { token, turnId: job._id, nativeId, questions });
                while (!stopRequested.has(job._id)) {
                  const response = await client.query(api.questions.response, { token, id });
                  if (response.cancelled) return null;
                  if (response.answers) return response.answers;
                  await new Promise(done => setTimeout(done, 500));
                }
                return null;
              } finally { turn.asking -= 1; dog?.active(); }
            },
          };
          dog = watchdog(engine, { idleMs: TURN_IDLE_MS, maxMs: TURN_TIMEOUT_MS }, () => turn.handle, {
            patient: () => Math.max(patience[job._id] ?? 0, retryingUntil),
            waiting: () => turn.asking > 0,
            end: () => endTurn(job._id),
          });
          if (job.projectId && !job.cwd) await mkdir(projectDirectory(job.projectId), { recursive: true });
          const outcome: TurnResult = await unlessGivenUp(engine.runTurn({
            resumeCursor: job.resumeCursor,
            instructions: job.instructions,
            // In a chat with someone else, what they wrote (and what was kept from it) reaches the engine defused, like the message.
            history: job.guest && job.history ? defuse(job.history) : job.history,
            recalled: job.guest && job.recalled ? defuse(job.recalled) : job.recalled,
            ...withText(withSkills(engine, job.prompt, job.guest || job.preparation), files.text),
            attachments: files.attachments,
            cwd: job.guest || job.preparation ? guestDir() : job.cwd ?? (job.projectId ? projectDirectory(job.projectId) : workdir),
            ...(job.projectId ? { projectId: job.projectId } : {}),
            model: job.requestedModel,
            ...(job.modelFallback ? { modelFallback: true } : {}),
            effort: job.requestedEffort,
            access: job.access ?? "supervised",
            tools: toolsFor(job.mcpUrl, job.conversationId, job.mcpGrant),
            ...(job.guest ? { guest: true } : {}),
            ...(job.preparation ? { preparation: true } : {}),
          }, sink)).catch((error) => {
            // What it wrote before it was given up on is kept, as for a failed turn.
            if (!dog?.expired() && !endedOnStop.has(job._id)) throw error;
            return { state: "failed", cursor: job.resumeCursor ?? "", text: latest, images: [], error: message(error) } satisfies TurnResult;
          }).finally(() => { dog?.done(); releaseEngine(); });
          const media = await keepMedia(job._id, job.channel, outcome.images);
          // A late failure keeps what the turn had already produced.
          const ended = endedOnStop.has(job._id);
          const failed = (outcome.state === "failed" && !ended) || dog.expired();
          if (engine && outcome.state === "completed" && !failed && outcome.cursor) compactWhenIdle(job.conversationId, engine, outcome.cursor);
          result = {
            ...(failed ? { error: dog.expired() ? dog.why() : outcome.error ?? `The ${engine.label} turn failed.`, errorCode: dog.expired() ? dog.code() : outcome.errorCode ?? (outcome.error && LIMIT_HIT.test(outcome.error) ? "limit" : "engine_failed") } : {}),
            ...(outcome.text || !failed ? { response: outcome.text } : {}),
            ...(ended || (!failed && outcome.state !== "completed") ? { stopped: true } : {}),
            ...(outcome.compacted ? { compacted: true } : {}),
            model: label,
            ...(media.length ? { media } : {}),
          };
        }
      } catch (error) {
        result = endedOnStop.has(job._id) ? { stopped: true, model: label } : { error: dog?.expired() ? dog.why() : message(error), errorCode: dog?.expired() ? dog.code() : turnErrorCode(error, LIMIT_HIT.test(message(error)) ? "limit" : "engine_failed"), model: label };
      } finally {
        releaseEngine();
        stopping.delete(job._id);
        endedOnStop.delete(job._id);
      }
      streamClosed = true;
      if (streamTimer) clearTimeout(streamTimer);
      // Persist the last words even when cancellation or transport failure omitted
      // the engine's final text; replay must not depend on an unfinished flush.
      if ((result.error || result.stopped) && !result.response?.trim() && latest) result = { ...result, response: latest.slice(0, 100_000) };
      // Keep the engine result even if acknowledgement delivery is temporarily unavailable.
      saveResult(job._id, result);
      await stream.flush().catch(() => {});
      // Where the engine's plan stands after the turn: a limit it refused the turn for, or, as it went through, none.
      if (engine && job.kind !== "compact") {
        const hit = result.errorCode === "limit" && result.error ? { at: Date.now(), message: result.error } : result.error || result.stopped ? undefined : null;
        if (hit) {
          await client.mutation(api.usage.report, { token, engine: kind, hit }).catch(() => {});
          await readLimits(engine, true);
        } else if (hit !== undefined) void client.mutation(api.usage.report, { token, engine: kind, hit }).catch(() => {});
        if (hit) console.log(yellow(`  ${engine.label} refused the turn for your plan's limit`));
        readLimitsSoon(engine);
      }
      // The trace's last report goes before the turn ends; Convex takes reports only while it runs.
      trace.drain(Date.now(), kind === "claude");
      await report();
    }
    // A bounded failed ack batch withholds finish; recoverTurns retries only the saved outcome/result.
    await settleSteers(job._id);
    await client.mutation(api.codex.finishTurn, { token, id: job._id, ...result });
    clearSteers(job._id);
    // Keep this optional turn off the delivery path. Never move the conversation to another provider for a hint.
    const helper = engines.get(job.engine);
    if (job.suggest && result.response && !result.error && !result.stopped && helper && stillQuick(helper)) {
      void (async () => {
        const context = await client.query(api.suggestions.context, { token, id: job._id });
        if (!context || !stillQuick(helper)) return;
        const text = await quickly(helper, () => suggestFollowUp(helper, context, quickPick(helper)));
        if (text) await client.mutation(api.suggestions.save, { token, id: job._id, text });
      })().catch(error => quickFailed(helper, error));
    }
  };

  /** How many turns run at once on this computer (PERRY_MAX_TURNS). */
  const MAX_TURNS = Math.max(1, Math.floor(Number(process.env.PERRY_MAX_TURNS)) || 4);
  let pumping = false;
  let pumpAgain = false;
  /** Start every queued turn that can start now, oldest first. */
  const pumpTurns = async () => {
    if (pumping) { pumpAgain = true; return; }
    pumping = true;
    try {
      do {
        pumpAgain = false;
        // A chat's turns go in order: one running or waiting holds back the chat's later ones.
        const held = new Set<string>([...active.values()].map((turn) => turn.conversationId));
        for (const next of turnQueue) {
          if (active.size >= MAX_TURNS) break;
          if (active.has(next._id) || held.has(next.conversationId)) continue;
          held.add(next.conversationId);
          // An engine being updated here starts nothing new until it is done (handleUpdate).
          if (next.engine && updating.has(next.engine)) continue;
          const engine = next.engine ? engines.get(next.engine) : undefined;
          // One turn at a time on such an engine, a quick one (a title, a write-up, a review) included.
          if (engine && !engine.capabilities.concurrentTurns && ([...active.values()].some((turn) => turn.engine === engine) || quickBusy(engine))) continue;
          claiming = next.engine ?? null;
          notIdle(next.conversationId);
          // The engine starts as soon as the claim answers; the queues it changed refresh behind it.
          const job = await client.mutation(api.codex.claimTurn, { token, id: next._id, grant: grantFor(engine, next.conversationId) }, { waitForQueries: false })
            .catch((error) => { console.error(red(`  could not claim a turn: ${message(error)}`)); return null; });
          if (!job) { claiming = null; continue; }
          const turn: Active = { jobId: job._id, conversationId: job.conversationId, engine: engines.get(job.engine), asking: 0, access: job.access ?? "supervised", ...(job.guest ? { guest: true } : {}) };
          active.set(job._id, turn);
          claiming = null;
          void runJob(job, turn)
            .catch((error) => console.error(red(`  turn failed: ${message(error)}`)))
            .finally(async () => {
              active.delete(job._id);
              turnQueue = await client.query(api.codex.queuedTurns, { token }).catch(() => turnQueue);
              void pumpTurns();
            });
        }
      } while (pumpAgain);
    } finally {
      pumping = false;
    }
  };
  watch(api.codex.queuedTurns, { token }, (jobs) => {
    turnQueue = jobs ?? [];
    void pumpTurns();
  });
  watch(api.codex.turnPatience, { token }, (until) => {
    patience = until ?? {};
  });
  watch(api.codex.stopRequests, { token }, (ids) => {
    stopRequested = new Set(ids ?? []);
    interruptIfAsked();
  });
  watch(api.codex.turnAccess, { token }, (access) => {
    accessNow = access ?? {};
    applyAccess();
  });
  watch(api.codex.pendingSteers, { token }, (steers) => {
    pendingSteers = steers ?? [];
    steerIfAsked();
  });

  // --- Updating an engine's CLI, as asked in Settings -----------------------------

  /** How long an update may run (PERRY_ENGINE_UPDATE_MS): past it, it is ended, and said to have failed. */
  const UPDATE_MS = Number(process.env.PERRY_ENGINE_UPDATE_MS) || 10 * 60_000;
  /** What runs on an engine here: its turns (a reply, a compaction) and quick turns. An update waits for all of them. */
  const busyOn = (kind: EngineKind) =>
    [...active.values()].filter((turn) => turn.engine?.kind === kind).length + (quickRunning.get(kind) ?? 0) + (claiming === kind ? 1 : 0)
    + (engines.get(kind)?.quickBusy?.() ? 1 : 0);
  /**
   * Update an engine's CLI the way it was installed here (versions.ts,
   * updatePlan), and look at it again. Never while anything runs on it: from
   * the moment it is taken on no new turn starts on that engine (pumpTurns),
   * and it waits for the ones running, saying so. One that would need admin
   * rights is not run: the owner is shown the command to run themselves.
   */
  const handleUpdate = async (request: { id: Id<"engineUpdates">; engine: EngineKind; install?: boolean }) => {
    if (updating.has(request.engine)) return;
    if (!await client.mutation(api.engineUpdates.claim, { token, id: request.id }).catch(() => false)) return;
    const kind = request.engine;
    const engine = engines.get(kind);
    const label = ENGINE_LABELS[kind];
    // One report at a time, in order, so what it printed last is never overwritten by what came before.
    // How it ended is tried again for a while: lost, Settings would say it was still updating.
    let reporting = Promise.resolve();
    const progress = (payload: Omit<FunctionArgs<typeof api.engineUpdates.progress>, "token" | "id">) => (reporting = reporting.then(async () => {
      for (let tries = payload.status === "waiting" || payload.status === "running" ? 1 : 10; tries > 0; tries--) {
        try {
          await client.mutation(api.engineUpdates.progress, { token, id: request.id, ...payload });
          return;
        } catch (error) {
          if (tries === 1) console.error(red(`  could not report ${label}'s update: ${message(error)}`));
          else await new Promise((resolve) => setTimeout(resolve, 3_000));
        }
      }
    }));
    updating.add(kind);
    // Once this update lets go of its locks, a retry may take them: this one's cleanup must not then end that one's.
    let released = false;
    try {
      // Not on this computer at all: installed into Perry's own folder for it (versions.ts, installPlan).
      const where = engine?.where?.();
      const plan = request.install ? installPlan(kind) : where ? updatePlan(kind, where) : undefined;
      if (!engine || !plan) throw new Error(`${label} can't be ${request.install ? "installed" : "updated"} from Perry on this computer.`);
      // Prefixing a pipeline with sudo would only elevate the downloader.
      const piped = process.platform !== "win32" && plan.command.includes("|");
      if (plan.locked.length) {
        if (piped) {
          await progress({ status: "error", error: `To update ${label}, check write access to ${plan.locked.join(" and ")} and try again.` });
          return;
        }
        console.log(yellow(`  ${label}'s update needs admin rights here (it writes to ${plan.locked.join(", ")}), so it was not run`));
        await progress({
          status: "elevate", command: plan.elevated,
          error: `Updating ${label} here writes to ${plan.locked.join(" and ")}, which needs ${process.platform === "win32" ? "administrator rights" : "sudo"}. Perry doesn't run anything with those.`,
        });
        return;
      }
      for (let said = "", busy = busyOn(kind); busy; busy = busyOn(kind)) {
        const waitingFor = `${busy === 1 ? "a reply" : `${busy} replies`} on ${label}`;
        if (waitingFor !== said) {
          said = waitingFor;
          console.log(dim(`  ${label}'s update waits for ${waitingFor} to finish`));
          await progress({ status: "waiting", waitingFor });
        }
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      // A look at the engines already under way ends first; after it, nothing looks at this one until it is done.
      await refreshEngines();
      const before = versionIn(statuses.get(kind)?.version);
      console.log(dim(`  ${request.install ? "installing" : "updating"} ${label}: ${plan.command}`));
      // Its processes hold the old CLI's files: they end first.
      replacing.add(kind);
      engine.reload?.();
      await progress({ status: "running", command: plan.command, output: "" });
      let sent = 0;
      let later: ReturnType<typeof setTimeout> | undefined;
      let latest = "";
      const ran = await runUpdate(plan, UPDATE_MS, (output) => {
        latest = output;
        // What it prints goes to Settings about twice a second.
        later ??= setTimeout(() => { later = undefined; sent = Date.now(); void progress({ status: "running", output: latest }); }, Math.max(0, sent + 500 - Date.now()));
      });
      clearTimeout(later);
      // A CLI just installed into Perry's folder is found from now on.
      addEngineBins();
      engine.reload?.();
      replacing.delete(kind);
      // Done with its files: a sign-in asked for the moment Settings shows it installed goes ahead.
      updating.delete(kind);
      released = true;
      await refreshEngines(true);
      const after = versionIn(statuses.get(kind)?.version);
      // An update that ended, or ended without changing the version, failed: why, from what it printed
      // (update-errors.ts), else how it ended. The exit code stays in the details.
      const failed = ran.timedOut || ran.code !== 0 || !after || after === before;
      if (failed) {
        const limit = UPDATE_MS >= 120_000 ? `${Math.round(UPDATE_MS / 60_000)} minutes` : `${Math.round(UPDATE_MS / 1000)} seconds`;
        const doing = request.install ? "install" : "update";
        const how = ran.timedOut ? `It didn't finish within ${limit}, so Perry stopped it.`
          : ran.code === null ? `The ${doing} couldn't start.`
          : ran.code !== 0 ? `The ${doing} stopped with exit code ${ran.code}.`
          // `curl … | sh` ends as the shell does, so an installer that could not be fetched still ends with 0.
          : after ? `It finished, but ${label} still says ${after}.` : `It finished, but ${label} doesn't answer now.`;
        const failure = ran.timedOut ? undefined : updateFailure(ran.output);
        const why = failure ? failureText(failure, label, request.install) : how;
        const output = failure ? `${ran.output}\n\n${how}`.trim() : ran.output;
        console.log(yellow(`  ${label}'s ${doing} failed: ${why}`));
        // A write it was refused is the administrator step, as when its folders were seen to need it beforehand,
        // where running it with sudo is what helps: not Homebrew (it refuses root), nor what Perry installs in his own folder.
        if (failure?.kind === "permission" && failure.canElevate && !request.install && plan.elevated !== plan.command && !/^\s*brew\s/.test(plan.command) && !piped) {
          await progress({ status: "elevate", command: plan.elevated, output, error: why });
        } else await progress({ status: "error", output, error: why });
      } else {
        console.log(green(request.install ? `  installed ${label} ${after}` : `  updated ${label} from ${before ?? "?"} to ${after}`));
        await progress({ status: "done", output: ran.output, to: after });
      }
    } catch (error) {
      await progress({ status: "error", error: message(error) });
    } finally {
      if (!released) {
        if (replacing.delete(kind)) {
          engine?.reload?.();
          void refreshEngines(true);
        }
        updating.delete(kind);
      }
      updatedAt.set(kind, Date.now());
      void pumpTurns();
    }
  };
  watch(api.engineUpdates.queued, { token }, (requests) => {
    for (const request of requests ?? []) void handleUpdate(request);
  });

  // New web chats to name, beside whatever turn is running, by the chat's own
  // engine when it is signed in here. A failure leaves the chat titled with its
  // first message; so does a computer with no engine that runs quick turns,
  // which leaves the naming to one that has.
  const naming = new Set<string>();
  watch(api.titles.pending, { token }, (requests) => {
    for (const request of requests ?? []) {
      if (naming.has(request.id)) continue;
      const namers = quickEngines(request.engine);
      if (!namers.length) continue;
      naming.add(request.id);
      void (async () => {
        if (!await client.mutation(api.titles.claim, { token, id: request.id })) return;
        let title: string | undefined;
        // The chat's own engine first; one that fails hands it to the next able one.
        for (const namer of namers) {
          if (!stillQuick(namer)) continue;
          try {
            // Counted while it runs, so an update of its engine waits for the whole of it.
            const named = await quickly(namer, () => nameChat(namer, request.text, quickPick(namer)));
            title = named.title;
            console.log(dim(`  named a chat "${title}" (${named.model ?? `${namer.label} default`})`));
            break;
          } catch (error) {
            quickFailed(namer, error);
            console.log(yellow(`  could not name a chat with ${namer.label}: ${message(error)}`));
          }
        }
        await client.mutation(api.titles.finish, { token, id: request.id, title });
      })()
        .catch((error) => console.error(red(`  Could not save a chat's name: ${message(error)}`)))
        .finally(() => naming.delete(request.id));
    }
  });

  // Calls the desktop pet listened to, written up as they end (convex/meetings.ts). Any runner with a quick-turn
  // engine may; what it reads comes with the claim, so the watch itself stays small.
  let writingMeeting = false;
  let meetingLease: ReturnType<typeof setInterval> | undefined;
  const writeMeetings = async () => {
    if (writingMeeting) return;
    writingMeeting = true;
    try {
      const requests = await client.query(api.meetings.pendingNotes, { token });
      for (const request of requests) {
        // Settings → Meetings' engine first, then the default, then the next able one, each in turn as one fails.
        const writers = quickEngines(request.engine);
        if (!writers.length) break;
        const meeting = await client.mutation(api.meetings.claimNotes, { token, id: request.id });
        if (!meeting) continue;
        const checkpoint = join(HOME, "meeting-writeups", `${request.id}.json`);
        meetingLease = setInterval(() => {
          void client.mutation(api.meetings.renewNotes, { token, id: request.id, claim: meeting.claim }).catch(() => {});
        }, 60_000);
        const failures: string[] = [];
        try {
          // Only the writing moves to the next engine; a write-up that is done is saved, however long that takes.
          let written: Awaited<ReturnType<typeof writeUpMeeting>> | undefined;
          for (const writer of writers) {
            if (!stillQuick(writer)) continue;
            try {
              written = await quickly(writer, () => writeUpMeeting(writer, meeting, standardPick(writer), checkpoint));
              console.log(dim(`  wrote up a call (${written.model ?? `${writer.label} default`})`));
              break;
            } catch (error) {
              quickFailed(writer, error);
              failures.push(`${writer.label}: ${message(error)}`);
              console.log(yellow(`  could not write up a call with ${writer.label}: ${message(error)}`));
            }
          }
          const result = written
            ? { title: written.title, markdown: written.markdown, expansions: written.expansions, actions: written.actions, ...(written.suggestions.length ? { suggestions: written.suggestions } : {}) }
            : { error: failures.join(" · ") || "No engine was free to write this up. The transcript is safe; try again." };
          for (let attempt = 1; ; attempt++) {
            try {
              await client.mutation(api.meetings.finishNotes, { token, id: request.id, claim: meeting.claim, ...result });
              break;
            } catch (error) {
              // The claim's lease runs out in its own time; until then this one keeps what it wrote.
              if (attempt >= 3) throw error;
              await new Promise((done) => setTimeout(done, attempt * 5000));
            }
          }
          if (written && existsSync(checkpoint)) unlinkSync(checkpoint);
        } catch (error) {
          console.error(red(`  Could not save a call's write-up: ${message(error)}`));
        } finally {
          clearInterval(meetingLease);
          meetingLease = undefined;
        }
      }
    } catch (error) {
      console.error(red(`  Could not save a call's write-up: ${message(error)}`));
    } finally {
      writingMeeting = false;
    }
  };
  watch(api.meetings.pendingNotes, { token }, () => { void writeMeetings(); });

  // The follow-up emails the owner asked for on finished calls: one answer-only turn each, on the engine that writes calls up.
  let draftingFollowUp = false;
  const draftFollowUps = async () => {
    if (draftingFollowUp || !quickEngine()) return;
    draftingFollowUp = true;
    try {
      for (const request of await client.query(api.meetings.pendingFollowUps, { token })) {
        const writers = quickEngines(request.engine);
        if (!writers.length) break;
        const meeting = await client.mutation(api.meetings.claimFollowUp, { token, id: request.id });
        if (!meeting) continue;
        const failures: string[] = [];
        let drafted: Awaited<ReturnType<typeof draftFollowUp>> | undefined;
        for (const writer of writers) {
          if (!stillQuick(writer)) continue;
          try {
            drafted = await quickly(writer, () => draftFollowUp(writer, meeting, standardPick(writer)));
            console.log(dim(`  drafted a follow-up (${drafted.model ?? `${writer.label} default`})`));
            break;
          } catch (error) {
            quickFailed(writer, error);
            failures.push(`${writer.label}: ${message(error)}`);
            console.log(yellow(`  could not draft a follow-up with ${writer.label}: ${message(error)}`));
          }
        }
        const result = drafted ? { subject: drafted.subject, body: drafted.body } : { error: failures.join(" · ") || "No engine was free to draft this." };
        for (let attempt = 1; ; attempt++) {
          try {
            await client.mutation(api.meetings.finishFollowUp, { token, id: request.id, claim: meeting.claim, ...result });
            break;
          } catch (error) {
            // Past its own limit the draft is marked failed by the server (convex/meetings.ts sweep); until then this one keeps what it wrote.
            if (attempt >= 3) { console.error(red(`  Could not save a follow-up draft: ${message(error)}`)); break; }
            await new Promise((done) => setTimeout(done, attempt * 5000));
          }
        }
      }
    } catch (error) {
      console.error(red(`  Could not draft a follow-up: ${message(error)}`));
    } finally {
      draftingFollowUp = false;
    }
  };
  watch(api.meetings.pendingFollowUps, { token }, () => { void draftFollowUps(); });
  // Also retry when an engine signed in after the pending query last changed.
  const meetingPoll = setInterval(() => { void writeMeetings(); void draftFollowUps(); }, 5 * 60_000);

  const stop = async () => {
    subscriptionsStopped = true;
    for (const unsubscribe of subscriptions) unsubscribe();
    subscriptions.clear();
    machineHost.stop();
    clearInterval(heartbeat);
    clearInterval(meetingPoll);
    clearInterval(meetingLease);
    for (const timer of idleTimers.values()) clearTimeout(timer);
    idleTimers.clear();
    for (const engine of engines.values()) engine.kill();
    rl?.close();
    client.close();
    console.log(dim("\n  runner stopped. Assistant has no hands here now.\n"));
    process.exit(0);
  };

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // Its terminal or console window closed.
  process.on("SIGHUP", stop);
}

/**
 * One process per runner token. Two would both claim that runner's turns,
 * and an engine lets only one process write to a session (Codex: "thread
 * already has an active writer"), so every other turn in a chat would fail.
 */
function holdLock(token: string) {
  mkdirSync(CONFIG_DIR, { recursive: true });
  const lock = join(CONFIG_DIR, `runner-${createHash("sha256").update(token).digest("hex").slice(0, 12)}.lock`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      process.on("exit", () => { try { if (readFileSync(lock, "utf8") === String(process.pid)) unlinkSync(lock); } catch { /* already removed, or another runner's now */ } });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = Number(readFileSync(lock, "utf8"));
      let alive = false;
      try { process.kill(pid, 0); alive = pid > 0; } catch (check) { alive = (check as NodeJS.ErrnoException).code === "EPERM"; }
      if (alive) {
        console.error(`\n${red(`This runner is already running (process ${pid}).`)} Stop it before starting another.\n`);
        process.exit(1);
      }
      unlinkSync(lock);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
