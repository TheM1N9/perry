/**
 * CI's end-to-end replays (.github/workflows/ci.yml), split across parallel jobs:
 *
 *   bun scripts/ci-replays.ts <shard> <of> [--start s1,s2,...]   e.g. 1 2, 2 2; or 1 1 for all of them
 *   bun scripts/ci-replays.ts --list <of> [--start ...]           which replays each shard runs here
 *
 * --start: seconds of work outside the replay list, such as typechecks or browser setup and checks.
 * Every shard must get the same --start.
 *
 * Each replay runs in turn with its own output folder under $RUNNER_TEMP/replays
 * (uploaded by the workflow), a time limit, and a group in the log. A failure does
 * not stop the rest: the summary at the end lists every replay with how long it
 * took, and the exit code is 1 if any failed. Shards are filled by each replay's
 * measured time on Windows (`seconds`: the median of four CI runs; Linux's for multi-device-sync, which runs only
 * there), longest first, so they finish together. Each run's summary below gives new times when they drift.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

type Replay = {
  name: string;
  /** node, with the loader that reads Perry's TypeScript, or bun, or plain node. */
  run: "node" | "node-audit" | "node-plain" | "node-strip" | "bun";
  script: string;
  args?: string[];
  /** Takes its output folder as its first argument. */
  out?: boolean;
  /** Its output folder in PERRY_E2E_OUTPUT instead. */
  outEnv?: boolean;
  /** Its temporary homes under $RUNNER_TEMP (PERRY_E2E_DIR), as the workflow gave it before. */
  e2eDir?: boolean;
  only?: NodeJS.Platform;
  /** Run only when a changed file matches (--changed lists them); with no list given, it always runs. */
  paths?: RegExp;
  seconds: number;
  minutes?: number;
};

const REPLAYS: Replay[] = [
  { name: "multi-device-sync", run: "bun", script: "artifacts/multi-device-sync/run.ts", out: true, e2eDir: true, only: "linux", seconds: 270, minutes: 12,
    // It starts a whole Perry on two computers, so anything the server, its schema, sync or startup reads.
    paths: /^(server\/|convex\/(schema|sync)\.ts$|convex\/lib\/sync\.ts$|app\/api\/sync\/|components\/dashboard\/sync-devices\.tsx$|scripts\/|artifacts\/(multi-device-sync|engine-acp)\/|package\.json$|pnpm-lock\.yaml$)/ },
  { name: "folder-trigger-queue", run: "node", script: "artifacts/folder-trigger-queue/run.mjs", out: true, seconds: 56 },
  { name: "windows-background", run: "bun", script: "artifacts/windows-background/run.ts", out: true, only: "win32", seconds: 48 },
  { name: "security-audit", run: "node-audit", script: "artifacts/security-audit-20261028/run.mjs", seconds: 58 },
  { name: "desktop-control", run: "node", script: "artifacts/desktop-control/run.mjs", out: true, seconds: 10 },
  { name: "browser-verification", run: "node", script: "artifacts/browser-verification/run.mjs", out: true, only: "win32", seconds: 126 },
  { name: "security-lifecycle", run: "node-audit", script: "artifacts/security-audit-20261028/lifecycle-replay.mjs", seconds: 30 },
  { name: "engine-protocol", run: "bun", script: "artifacts/auto-routing/run.ts", args: ["--protocol-only"], out: true, seconds: 27 },
  { name: "message-delivery", run: "node", script: "artifacts/message-lifecycle/delivery.mjs", out: true, only: "win32", seconds: 24, minutes: 3 },
  { name: "job-share-file", run: "node", script: "artifacts/job-share-file/run.mjs", out: true, seconds: 19 },
  { name: "acp-progress", run: "node", script: "artifacts/whatsapp-progress/acp.mjs", out: true, e2eDir: true, seconds: 20 },
  { name: "guest-files", run: "node", script: "artifacts/guest-files/run.mjs", out: true, seconds: 19 },
  { name: "unattended-work", run: "node", script: "artifacts/unattended-work/run.mjs", out: true, seconds: 16 },
  { name: "internet-routing", run: "node", script: "artifacts/internet-routing/run.ts", outEnv: true, seconds: 17 },
  { name: "task-presence", run: "node", script: "artifacts/task-presence/run.mjs", out: true, seconds: 3 },
  { name: "jobs-inherit-access", run: "node", script: "artifacts/jobs-inherit-access/run.mjs", out: true, seconds: 13 },
  { name: "guest-reactions", run: "node", script: "artifacts/guest-reactions/run.mjs", out: true, seconds: 12 },
  { name: "scroll", run: "node", script: "artifacts/scroll/run.mjs", out: true, seconds: 12 },
  { name: "choose-engine-setup", run: "bun", script: "artifacts/choose-engine/run.ts", args: ["--setup-only"], out: true, e2eDir: true, seconds: 11 },
  { name: "whatsapp-progress", run: "node", script: "artifacts/whatsapp-progress/run.mjs", out: true, e2eDir: true, seconds: 5 },
  { name: "machine-lifecycle", run: "node", script: "artifacts/machine-lifecycle/run.mjs", out: true, only: "win32", seconds: 4 },
  { name: "worker-webhook", run: "node", script: "artifacts/worker-webhook/run.mjs", out: true, seconds: 7 },
  { name: "phone-questions", run: "node", script: "artifacts/phone-questions/run.mjs", out: true, seconds: 3 },
  { name: "prompt-speed", run: "bun", script: "artifacts/prompt-speed/run.ts", out: true, seconds: 1 },
  { name: "indexed-reads", run: "node", script: "artifacts/trace-settlement/run.ts", seconds: 2 },
  { name: "library-lifecycle", run: "node", script: "artifacts/library/lifecycle.mjs", out: true, seconds: 3 },
  { name: "parallel-sessions", run: "node", script: "artifacts/parallel-sessions/run.ts", outEnv: true, seconds: 3 },
  { name: "security-client", run: "node-audit", script: "artifacts/security-audit-20261028/client-replay.mjs", seconds: 4 },
  { name: "automatic-brain", run: "node", script: "artifacts/memory-capture/automatic.mjs", out: true, seconds: 3 },
  { name: "brain-diverted", run: "node", script: "artifacts/memory-capture/diverted.mjs", out: true, seconds: 3 },
  { name: "message-lifecycle", run: "node", script: "artifacts/message-lifecycle/run.ts", outEnv: true, seconds: 2 },
  { name: "stream-reconnect", run: "node", script: "artifacts/computer-control/stream-reconnect.mjs", out: true, only: "win32", seconds: 12 },
  { name: "full-access-approvals", run: "node", script: "artifacts/tool-approval-routing/full-access.ts", out: true, seconds: 2 },
  { name: "bounded-interruptions", run: "node", script: "artifacts/autopilot/interruptions.mjs", out: true, seconds: 4 },
  { name: "weekly-drafts", run: "node", script: "artifacts/autopilot/weekly.mjs", out: true, seconds: 4 },
  { name: "stream-integration", run: "node-strip", script: "artifacts/pr-300/stream-integration.mjs", seconds: 1 },
  { name: "file-render-integration", run: "node-plain", script: "artifacts/pr-300/file-render-integration.mjs", seconds: 2 },
  { name: "progress-adapters", run: "node", script: "artifacts/whatsapp-progress/adapters.mjs", out: true, e2eDir: true, seconds: 1 },
  { name: "orphan-tasks", run: "node", script: "artifacts/orphan-tasks/run.mjs", seconds: 2 },
  // Seconds measured on Linux in the authoring sandbox, not yet on a CI runner (#775): their first runs' summaries give the real times.
  { name: "source-update", run: "node-plain", script: "artifacts/source-update/run.mjs", out: true, e2eDir: true, only: "linux", seconds: 5, minutes: 3,
    paths: /^(scripts\/|pet\/|runner\/|convex\/lib\/|package\.json$|artifacts\/source-update\/)/ },
  { name: "engine-updates", run: "bun", script: "artifacts/engine-updates/run.ts", out: true, e2eDir: true, only: "linux", seconds: 41, minutes: 8,
    paths: /^(runner\/(versions|index|home)\.ts$|runner\/engines\/|convex\/(engineUpdates|engines)\.ts$|convex\/lib\/engines\.ts$|scripts\/setup\.ts$|artifacts\/(engine-updates|engine-acp)\/)/ },
  { name: "windowless-browser", run: "node", script: "artifacts/windowless-browser/run.mjs", out: true, only: "linux", seconds: 45, minutes: 6,
    paths: /^(convex\/lib\/browser|server\/browser-|lib\/browser-protocol\.ts$|artifacts\/windowless-browser\/)/ },
  { name: "panel-auto-open", run: "bun", script: "artifacts/panel-auto-open/run.ts", out: true, e2eDir: true, only: "linux", seconds: 86, minutes: 8,
    paths: /^(components\/dashboard\/chat\/|convex\/dashboard\.ts$|convex\/lib\/browser|server\/browser-|artifacts\/(panel-auto-open|engine-acp)\/)/ },
];

const LOADERS = {
  node: ["--experimental-transform-types", "--import", "./artifacts/secrets-at-rest/node-loader.mjs"],
  "node-audit": ["--experimental-transform-types", "--import", "./artifacts/security-audit-20261028/loader.mjs"],
  "node-strip": ["--experimental-strip-types"],
  "node-plain": [],
} as const;

const argv = process.argv.slice(2);
const startAt = argv.indexOf("--start");
const start = startAt >= 0 ? argv.splice(startAt, 2)[1].split(",").map(Number) : [];
const changedAt = argv.indexOf("--changed");
// The files a pull request changes, one per line (CI's changes job); none given means every replay runs.
const changed = changedAt >= 0 ? readFileSync(argv.splice(changedAt, 2)[1], "utf8").split("\n").filter(Boolean) : null;
const listing = argv[0] === "--list";
const [shard, of] = listing ? [1, Number(argv[1])] : argv.map(Number);
if (!Number.isInteger(shard) || !Number.isInteger(of) || shard < 1 || shard > of || start.some((n) => !Number.isFinite(n))) {
  throw new Error("usage: bun scripts/ci-replays.ts <shard> <of> [--start s1,s2,...] | --list <of> [--start ...]");
}

// Longest first, each to the shard with the least time so far: the same split on every run, and every replay
// in exactly one shard.
const here = REPLAYS.filter((replay) => (!replay.only || replay.only === process.platform)
  && (!replay.paths || !changed || changed.some((file) => replay.paths!.test(file))));
const skipped = REPLAYS.filter((replay) => !here.includes(replay) && (!replay.only || replay.only === process.platform));
if (skipped.length) console.log(`not affected by this change: ${skipped.map((replay) => replay.name).join(", ")}`);
const loads = Array.from({ length: of }, (_, index) => start[index] ?? 0);
const shards: Replay[][] = Array.from({ length: of }, () => []);
for (const replay of [...here].sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name))) {
  const least = loads.indexOf(Math.min(...loads));
  loads[least] += replay.seconds;
  shards[least].push(replay);
}
if (listing) {
  shards.forEach((list, index) => console.log(`shard ${index + 1}: ${loads[index]}s  ${list.map((replay) => replay.name).join(" ")}`));
  const all = shards.flat().map((replay) => replay.name);
  console.log(new Set(all).size === here.length && all.length === here.length ? `every one of ${here.length} replays in exactly one shard` : "SHARDS DO NOT COVER EVERY REPLAY ONCE");
  process.exit(new Set(all).size === here.length && all.length === here.length ? 0 : 1);
}
const mine = shards[shard - 1];

const temp = process.env.RUNNER_TEMP ?? tmpdir();
const root = join(temp, "replays");
mkdirSync(root, { recursive: true });

function runOne(replay: Replay): Promise<{ ok: boolean; seconds: number; why?: string }> {
  const out = join(root, replay.name);
  mkdirSync(out, { recursive: true });
  const args = [...(replay.run === "bun" ? [] : LOADERS[replay.run]), replay.script, ...(replay.out ? [out] : []), ...(replay.args ?? [])];
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(replay.run === "bun" ? "bun" : "node", args, {
      stdio: "inherit",
      // No replay needs the sentence model; without this, memory search would download it (scripts/no-sentence-model.mjs).
      env: { PERRY_EMBED_WORKER: join(process.cwd(), "scripts/no-sentence-model.mjs"), ...process.env, ...(replay.e2eDir ? { PERRY_E2E_DIR: temp } : {}), ...(replay.outEnv ? { PERRY_E2E_OUTPUT: out } : {}) },
    });
    const limit = setTimeout(() => { child.kill(); }, (replay.minutes ?? 6) * 60_000);
    child.on("error", (error) => { clearTimeout(limit); resolve({ ok: false, seconds: (Date.now() - started) / 1000, why: String(error) }); });
    child.on("exit", (code, signal) => {
      clearTimeout(limit);
      resolve({ ok: code === 0, seconds: (Date.now() - started) / 1000, ...(code === 0 ? {} : { why: signal ? `stopped (${signal}), over its time limit` : `exit ${code}` }) });
    });
  });
}

const results: Array<{ name: string; ok: boolean; seconds: number; why?: string }> = [];
for (const replay of mine) {
  console.log(`::group::${replay.name}`);
  const result = await runOne(replay);
  console.log("::endgroup::");
  if (!result.ok) console.log(`::error title=${replay.name}::${replay.script} failed: ${result.why}`);
  results.push({ name: replay.name, ...result });
}

console.log(`\nShard ${shard} of ${of} on ${process.platform}:`);
for (const result of results) console.log(`${result.ok ? "ok  " : "FAIL"} ${result.seconds.toFixed(0).padStart(4)}s  ${result.name}${result.why ? `  (${result.why})` : ""}`);
writeFileSync(join(root, `summary-${shard}-of-${of}.json`), `${JSON.stringify(results, null, 2)}\n`);
process.exit(results.every((result) => result.ok) ? 0 : 1);
