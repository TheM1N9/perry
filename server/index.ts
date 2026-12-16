import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import crons from "../convex/crons";
import http from "../convex/http";
import schema from "../convex/schema";
import { keepHomePrivate, keepPrivate } from "../pet/private.js";
import { envFile, HOME, PATHS, readRunnerConfig, writeRunnerConfig } from "../runner/home";
import { backupBeforeModelChange, moveVectorsOut } from "./brainIndex";
import { runningCommit } from "../convex/lib/checkout";
import { EMBED_MODEL } from "../convex/lib/embed";
import { modules } from "./modules";
import { Runtime, TAKEOVER_GRACE_MS } from "./runtime";
import { finishCredentialKeySwap, initializeCredentialEncryption } from "./credential-encryption";
import { runAnywhere } from "./anywhere";
import { SyncEngine } from "./sync/engine";
import { dropOldWhatsAppAuth, hasWhatsAppCopy, releaseWhatsAppAuth } from "./whatsapp-auth";
import { pollTelegram } from "./telegram";
import { runTriggers } from "./triggers";
import { runWake } from "./wake";
import { runWhatsApp } from "./whatsapp";

/**
 * Perry's backend, inside the dashboard's server process: one SQLite file in
 * ~/.perry, the functions in convex/, their scheduler and crons, Telegram and WhatsApp.
 * This process is the only one that opens the database; the runner, the CLI
 * and the browser all go through /api/backend.
 */

export const PORT = Number(process.env.PERRY_PORT ?? process.env.PORT ?? 7377);
/** This server as the runner on this machine reaches it. */
export const LOCAL_URL = `http://127.0.0.1:${PORT}`;

type Global = { __perry?: { runtime: Runtime; started: boolean; sync?: SyncEngine; stopDuties?: () => Promise<void>; shutdown?: AbortSignal; anywhereMark?: string } };
const box = globalThis as Global;

export function dashboardShutdownSignal(): AbortSignal | undefined {
  return box.__perry?.shutdown;
}

export function backend(): Runtime {
  if (!box.__perry) {
    mkdirSync(HOME, { recursive: true, mode: 0o700 });
    if (!keepHomePrivate(HOME)) console.warn(`[perry] other users of this computer may be able to open ${HOME}: its permissions could not be changed`);
    // A checkout keeps its settings outside Perry's home.
    keepPrivate(envFile());
    const sql = new DatabaseSync(process.env.PERRY_DB ?? join(HOME, "perry.sqlite"));
    // PERRY_DB may be outside it too. A new database is still empty here, and SQLite gives -wal and -shm its mode.
    const { file: database } = sql.prepare("PRAGMA database_list").get() as { file: string };
    if (database) for (const file of [database, `${database}-wal`, `${database}-shm`]) {
      if (!keepPrivate(file)) console.warn(`[perry] other users of this computer may be able to read ${file}: its permissions could not be changed`);
    }
    try {
      // A credential key taken while joining a sync group, finished if a crash came between its steps.
      finishCredentialKeySwap(sql, HOME);
      initializeCredentialEncryption(sql, HOME);
    } catch (error) {
      sql.close();
      throw error;
    }
    const runtime = new Runtime(sql, schema as never, modules, {
      storageDir: join(HOME, "storage"),
      crons: crons as never,
      http: http as never,
    });
    box.__perry = { runtime, started: false };
  }
  return box.__perry.runtime;
}

/**
 * The runner on this machine connects to this server with a token like any
 * other; here it gets one without asking, as a process on the same machine and
 * user already could read everything in ~/.perry. A runner.json pointing
 * somewhere else (the old Convex deployment) is moved over, keeping its folder.
 * One whose token this server knows is already this machine's runner, only at
 * an old address (Perry's port moved from 3000): it keeps its token, so its
 * chats stay with it.
 */
async function pairThisMachine(runtime: Runtime) {
  const config = readRunnerConfig();
  if (config.token) {
    const known = await runtime.exclusive(() =>
      runtime.store.query("runners").withIndex("by_token", (q) => q.eq("token", config.token)).first());
    if (known && !known.revoked) {
      if (config.url !== LOCAL_URL) writeRunnerConfig({ ...config, url: LOCAL_URL });
      return;
    }
  }
  const token = randomBytes(32).toString("base64url");
  const name = config.name ?? hostname();
  await runtime.runMutation("runner:createToken", { name, token }, { internal: true });
  // The server now starts before the runner. Leave the folder to the runner, which works in the release in use
  // (or the checkout `perry run` starts it from), never a folder of the server's choosing.
  writeRunnerConfig({ ...config, url: LOCAL_URL, token, name });
  console.log(`[perry] connected this computer (${name}) to the local backend`);
}

/**
 * The default engine the owner chose in `perry setup` while Perry was not
 * running, waiting in Perry's home: it becomes the default, once.
 */
async function engineFromSetup(runtime: Runtime) {
  if (!existsSync(/*turbopackIgnore: true*/ PATHS.engineChoice)) return;
  try {
    const { engine } = JSON.parse(readFileSync(/*turbopackIgnore: true*/ PATHS.engineChoice, "utf8")) as { engine?: string };
    await runtime.runMutation("installation:setDefaultEngine", { engine }, { internal: true });
  } catch (error) {
    console.error(`[perry] could not take the default engine perry setup chose: ${String(error)}`);
  }
  rmSync(/*turbopackIgnore: true*/ PATHS.engineChoice, { force: true });
}

/**
 * PERRY_ENGINE in the server's own environment names the default engine of
 * an install that has none chosen yet, as `perry setup --engine` does: a
 * choice whoever started it made (a test Perry, a scripted install), never a
 * guess. One already chosen is left as it is.
 */
async function engineFromEnvironment(runtime: Runtime) {
  const named = process.env.PERRY_ENGINE?.trim().toLowerCase();
  if (!named) return;
  const install = (await runtime.runQuery("installation:get", {}, { internal: true })).value as { defaultEngine?: string } | null;
  if (install?.defaultEngine) return;
  await runtime.runMutation("installation:setDefaultEngine", { engine: named }, { internal: true })
    .catch((error) => console.error(`[perry] PERRY_ENGINE=${named} is not an engine Perry can use: ${String(error)}`));
}

/**
 * Brain's index brought up to date (issue #220): vectors from inside the rows
 * moved to the vector index, after a backup (server/brainIndex.ts); who each
 * line mentions read for lines from before (pages.indexMentions, in batches).
 * The word index builds itself when the store opens (server/db.ts). A failure
 * is said and leaves Brain searchable by words, its lines embedded again.
 */
export async function updateBrainIndex(runtime: Runtime): Promise<boolean> {
  let backedUp = false;
  try {
    const done = await moveVectorsOut(runtime);
    backedUp = Boolean(done.backup);
    if (done.moved || done.dropped) console.log(`[perry] moved ${done.moved} vectors out of Brain's rows into its vector index (${done.dropped} to make again); backup in ${done.backup}`);
  } catch (error) {
    console.error(`[perry] could not move Brain's vectors; its lines are embedded again instead: ${String(error)}`);
  }
  // A new sentence model writes over every line's vector: a copy first, and without one no line is embedded again.
  let embedding = true;
  try {
    const backup = await backupBeforeModelChange(runtime, EMBED_MODEL, backedUp);
    if (backup) console.log(`[perry] Brain's lines will be embedded again with ${EMBED_MODEL}; backup in ${backup}`);
  } catch (error) {
    embedding = false;
    console.error(`[perry] could not back Brain up before embedding its lines again with ${EMBED_MODEL}, so they are not, until the next start; search by words works: ${String(error)}`);
  }
  await runtime.runMutation("pages:indexMentions", {}, { internal: true }).catch((error) => console.error(`[perry] could not read who Brain's lines mention: ${String(error)}`));
  // Vectors from before the archive get their live key; then a pass of the archive (archive.ts), in batches.
  await runtime.runMutation("archive:keyVectors", {}, { internal: true }).catch((error) => console.error(`[perry] could not key Brain's vectors: ${String(error)}`));
  await runtime.runMutation("archive:run", {}, { internal: true }).catch((error) => console.error(`[perry] could not archive Brain's unused lines: ${String(error)}`));
  return embedding;
}

/**
 * Changes to Perry's data that run once after an update (each says "nothing once
 * done"). Synced, only the computer acting as main runs them, so two computers
 * never both make what a migration makes; the others receive the result
 * (failure-cases.md, 22).
 */
async function upkeep(runtime: Runtime) {
  // A chat from before projects that kept its memory to itself becomes a project of its own.
  await runtime.runMutation("projects:migrate", {}, { internal: true });
  // Every note's paragraphs as lines that search finds with the memories (pages.ts); nothing once done.
  await runtime.runMutation("pages:indexAll", {}, { internal: true });
  await runtime.runMutation("compaction:applyPendingUpkeep", {}, { internal: true });
  // The Library (issue #216): every chat file from before it; nothing once done.
  // Its failure does not hold up the steps after it, and upkeep is tried again for it.
  const library = await runtime.runMutation("library:backfill", {}, { internal: true }).then(() => null, (error: unknown) => error);
  // Held handoffs of chats that run on no computer yet; each computer resumes its own chats' as it starts.
  if (!mainHandoffsResumed) { await runtime.runMutation("tasks:resumeHandoffs", { on: "main" }, { internal: true }); mainHandoffsResumed = true; }
  // In the background, so years of Brain never hold up the dashboard: its index brought up to date, then the lines
  // without a vector from the model in use (new ones, or all of them after the model changed) embedded.
  if (!brainIndexing) startBrainIndex(runtime);
  if (library) throw new Error(`could not bring the Library up to date: ${String(library)}`);
}

/** Each once a process, whatever upkeep tries again. */
let brainIndexing = false;
let mainHandoffsResumed = false;

function startBrainIndex(runtime: Runtime) {
  brainIndexing = true;
  void updateBrainIndex(runtime)
    .then(async (embedding) => {
      if (!embedding) return;
      // Until now no run embeds (memories.embedMissing), so none writes over a vector before the backup above.
      (globalThis as { __perryBrainIndexed?: boolean }).__perryBrainIndexed = true;
      await runtime.runAction("memories:embedMissing", {}, { internal: true });
    })
    .catch((error) => console.error(`[perry] could not embed Brain's lines: ${String(error)}`));
}

type Duty = { start: () => () => unknown; stop: (() => unknown) | null };

/**
 * What only one computer should do (failure-cases.md, 23–30), started and
 * stopped as this computer starts or stops acting as main: the data upkeep
 * above, Telegram, event triggers and wake timers. WhatsApp runs on the computer
 * holding its session or, while none does, on the main one, which links it.
 * Unsynced this computer is main, so everything runs, as before sync.
 */
function superviseDuties(runtime: Runtime, engine: SyncEngine) {
  const duties: Record<string, Duty> = {
    telegram: { start: () => pollTelegram(runtime), stop: null },
    triggers: { start: () => runTriggers(runtime), stop: null },
    wake: { start: () => runWake(runtime), stop: null },
  };
  let upkept = false;
  let upkeepAfter = 0;
  let whatsapp: (() => Promise<void>) | null = null;
  let busy = false;
  let closed = false;
  const evaluate = async () => {
    if (busy || closed) return;
    busy = true;
    try {
      const primary = runtime.roles.primary();
      for (const [name, duty] of Object.entries(duties)) {
        if (primary && !duty.stop) { duty.stop = duty.start(); if (runtime.sync.enabled) console.log(`[perry] ${name}: running on this computer`); }
        else if (!primary && duty.stop) { const stop = duty.stop; duty.stop = null; try { await stop(); } catch (error) { console.error(`[perry] ${name}: did not stop cleanly: ${String(error)}`); } console.log(`[perry] ${name}: left to the main computer`); }
      }
      // Done once it has all gone through; a failure is tried again in a few minutes (each step is nothing once done).
      if (primary && !upkept && Date.now() >= upkeepAfter) {
        try { await upkeep(runtime); upkept = true; }
        catch (error) { upkeepAfter = Date.now() + 5 * 60_000; console.error(`[perry] upkeep failed; trying again in five minutes: ${String(error)}`); }
      }
      const link = runtime.sync.enabled ? (await runtime.runQuery("whatsapp:link", {}, { internal: true })).value as { device?: string; status?: string } | null : null;
      // The holder silent past the takeover grace, and a copy of its session here: main takes WhatsApp over until the holder is back.
      const takeover = Boolean(link?.device && link.device !== engine.device && runtime.roles.primary()
        && runtime.roles.silentPeers(TAKEOVER_GRACE_MS).includes(link.device) && await hasWhatsAppCopy(runtime));
      // Main read again: it may have changed while upkeep and the link query ran.
      const here = !runtime.sync.enabled || link?.device === engine.device || (!link?.device && runtime.roles.primary()) || (takeover && runtime.roles.primary());
      // Shut down while the link was read: nothing would stop a worker started now.
      if (closed) return;
      if (here && !whatsapp) {
        // A new link made here: a session kept from an older one (a copy, or this computer's own) is dropped first, so it pairs afresh.
        if (runtime.sync.enabled && !takeover) await dropOldWhatsAppAuth(runtime);
        if (closed) return;
        whatsapp = runWhatsApp(runtime);
      }
      else if (!here && whatsapp) { const stop = whatsapp; whatsapp = null; await stop(); console.log("[perry] WhatsApp: left to the computer holding it"); }
      // Held by the computer whose connection opened (whatsapp:report). A link connected here before sync was on has no holder yet: held here.
      // A session from a link another computer now holds is let go (failure-cases.md, 29).
      if (here && runtime.sync.enabled && link?.status === "connected" && !link.device) await runtime.runMutation("sync:holdWhatsApp", { device: engine.device }, { internal: true });
      if (!here && link?.device && link.device !== engine.device && await runtime.kv.get("whatsapp:auth:creds") !== null) await releaseWhatsAppAuth(runtime, engine.device);
    } catch (error) {
      console.error(`[perry] could not decide what runs on this computer: ${String(error)}`);
    } finally { busy = false; }
  };
  const unsubscribe = engine.onRole(() => void evaluate());
  // A role change comes by onRole. What is left to look at is another computer taking WhatsApp (synced only) and a failed
  // upkeep trying again after five minutes, so unsynced there is almost nothing to wake for.
  // Read each time: a computer joining a group changes it without a restart.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const again = () => { timer = setTimeout(() => { void evaluate().finally(() => { if (!closed) again(); }); }, runtime.sync.enabled ? 5_000 : 60_000); };
  again();
  void evaluate();
  return async () => {
    closed = true;
    unsubscribe();
    clearTimeout(timer);
    for (const duty of Object.values(duties)) if (duty.stop) { const stop = duty.stop; duty.stop = null; await stop(); }
    if (whatsapp) { const stop = whatsapp; whatsapp = null; await stop(); }
  };
}

/** The sync engine, once the backend has started; null before. */
export function syncEngine(): SyncEngine | null {
  return box.__perry?.sync ?? null;
}

/** Start the scheduler, crons, sync, Telegram, WhatsApp, event triggers and the wake timer. Called once, from instrumentation.ts. */
export async function startBackend() {
  const runtime = backend();
  if (box.__perry!.started) return;
  box.__perry!.started = true;
  // Now, while the files here are still the ones it runs: a pull later changes them, and not this server.
  void runningCommit();
  let engine: SyncEngine;
  try {
    engine = await startParts(runtime);
  } catch (error) {
    // Nothing half-started is left, so a later call starts over.
    await box.__perry!.sync?.stop();
    box.__perry!.sync = undefined;
    for (const name of ["__perrySync", "__perrySyncControl"]) delete (globalThis as Record<string, unknown>)[name];
    runtime.roles = { primary: () => true, silentPeers: () => [] };
    runtime.missingFile = undefined;
    box.__perry!.started = false;
    throw error;
  }
  if (process.env.NODE_ENV === "production") {
    // Next stops accepting requests before waiting for the responses already in progress.
    // Event streams have no natural end, so close them as soon as the signal arrives.
    const shutdown = new AbortController();
    box.__perry!.shutdown = shutdown.signal;
    const drain = (signal: NodeJS.Signals) => {
      process.off("SIGINT", drain);
      process.off("SIGTERM", drain);
      console.error(`[perry] Dashboard draining (${signal}).`);
      shutdown.abort();
    };
    process.once("SIGINT", drain);
    process.once("SIGTERM", drain);
  }
  // The sentence model is not loaded here: it costs hundreds of MB, so it loads with the first search or line to
  // embed (convex/lib/embed.ts), and that first search waits the few seconds it takes (memories.byMeaning).
  box.__perry!.stopDuties = superviseDuties(runtime, engine);
  // On every computer that has it on, main or not: a phone dials the computer it paired with. Its worker goes with this process.
  const stopAnywhere = runAnywhere(runtime, (mark) => { box.__perry!.anywhereMark = mark; });
  box.__perry!.shutdown?.addEventListener("abort", () => void stopAnywhere(), { once: true });
  // Let the dashboard and runner connect before scanning up to 5,000 local files. Opening
  // the Library sooner still requests an immediate refresh, on every computer.
  const signal = dashboardShutdownSignal();
  void delay(1000, undefined, { signal, ref: false })
    .then(() => runtime.runAction("library:sync", { startup: true }, { internal: true }))
    .catch((error) => { if (!signal?.aborted) console.error(`[perry] could not bring the Library up to date: ${String(error)}`); });
  console.log(`[perry] backend ready: ${runtime.functions().length} functions, data in ${HOME}${runtime.sync.enabled ? `, syncing as ${engine.device}` : ""}`);
}

/** Everything before the duties, in order; the sync engine it started. */
async function startParts(runtime: Runtime): Promise<SyncEngine> {
  // Also brings an install from before the default engine was asked for forward: Codex, as it was, written down.
  await runtime.runMutation("installation:ensure", {}, { internal: true });
  await engineFromSetup(runtime);
  await engineFromEnvironment(runtime);
  await pairThisMachine(runtime).catch((error) => console.error(`[perry] could not connect this computer: ${String(error)}`));
  // After joining a sync group this computer's runner is connected again (its row was in the data replaced).
  (globalThis as { __perryReconnectRunner?: () => Promise<void> }).__perryReconnectRunner = () => pairThisMachine(runtime);
  const engine = new SyncEngine(runtime);
  runtime.missingFile = (path) => engine.fetchMissing({ path });
  try { await engine.start(); }
  catch (error) { await engine.stop(); throw error; }
  box.__perry!.sync = engine;
  // No pet's change stream is open yet: any a stopped server left marked running are not (convex/todos.ts, link). After the
  // engine started, so synced it lets go of this computer's own pet alone.
  await runtime.runMutation("todos:unlinkAll", {}, { internal: true });
  // Held handoffs of the chats that run on this computer, after a restart (all of them, unsynced).
  await runtime.runMutation("tasks:resumeHandoffs", { on: "this" }, { internal: true });
  await runtime.runAction("media:sweepScreenshots", {}, { internal: true })
    .catch(() => console.error("[perry] Screenshot cleanup will retry."));
  runtime.start();
  // How an update went is read now, not at the cron's first minute: the page that asked for it is waiting to reload.
  void runtime.runAction("updates:tick", {}, { internal: true }).catch((error) => console.error(`[perry] could not read how the last update went: ${String(error)}`));
  return engine;
}
