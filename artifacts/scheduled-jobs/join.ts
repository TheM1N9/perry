/**
 * How each built-in job came to have two copies, replayed with two Perrys from the production build ("Desk" and
 * "Laptop", each with its own throwaway home and port; no runner, no engine, nothing outside this machine).
 *
 * A computer running on its own is main: it runs the minute cron, whose jobs.tick makes any built-in job that is
 * missing. When it joins another computer's sync its data is emptied and the group's arrives over the next
 * exchanges, which take minutes for a real install. Before the fix it stayed main all that while, so a tick in
 * between found no jobs, made all four built-in jobs again, and synced them back: two of each, on both computers,
 * each going on to run with its own chat.
 *
 * Here the desk has some 1,200 rows ahead of its jobs, and is frozen (SIGSTOP) as soon as the laptop has joined,
 * for longer than a minute, so the laptop sits mid-catch-up across at least one minute cron; then the desk goes on.
 *
 * Then the laptop leaves, joins again, and loses the desk for good before it has caught up: it does no main duties,
 * and Stop syncing this computer (Settings → Computers → Sync), with the desk unreachable, has it run on its own again.
 *
 *   pnpm build && bun artifacts/scheduled-jobs/join.ts /tmp/perry-scheduled-jobs-join
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { perry, sleep } from "../engine-acp/harness";

const outDir = process.argv[2] ?? join(process.env.TMPDIR ?? "/tmp", "perry-scheduled-jobs-join");
// Pairing asks that Perry listens on the network; the servers themselves listen on this computer alone.
// Joining can tidy the settings file it finds (server/sync/engine.ts): one that isn't there, never this checkout's .env.local.
const env = { PERRY_ENV_FILE: join(outDir, "no-settings.env"), PERRY_HOST: "0.0.0.0", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "" };
const A = await perry({ name: "join-desk", outDir: join(outDir, "desk"), engine: "grok", runnerEnv: () => ({}), env, host: "127.0.0.1" });
const B = await perry({ name: "join-laptop", outDir: join(outDir, "laptop"), engine: "grok", runnerEnv: () => ({}), env, host: "127.0.0.1" });
writeFileSync(join(A.home, "runner.json"), JSON.stringify({ name: "Desk" }));
writeFileSync(join(B.home, "runner.json"), JSON.stringify({ name: "Laptop" }));

const KINDS = ["heartbeat", "daily-summary", "consolidate", "brain-review"];
type P = typeof A;
const builtins = (p: P) => p.rows("jobs").filter((row) => row.builtin);
const perKind = (p: P) => Object.fromEntries(KINDS.map((kind) => [kind, builtins(p).filter((row) => row.builtin === kind).length]));
/** A process and everything it started, so a frozen server answers nothing at all. */
const tree = (pid: number): number[] => {
  const children = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).stdout.split("\n").map((line) => Number(line.trim())).filter(Boolean);
  return [pid, ...children.flatMap(tree)];
};
const signal = (pid: number, name: NodeJS.Signals) => { for (const each of tree(pid)) { try { process.kill(each, name); } catch { /* gone */ } } };

let frozen: number | null = null;
try {
  const desk = A.start("server");
  B.start("server");
  for (const p of [A, B]) await p.until(() => fetch(`${p.BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server to start", 120);
  for (const p of [A, B]) {
    await p.call("jobs:tick");
    await p.until(() => KINDS.every((kind) => builtins(p).some((row) => row.builtin === kind)), "the built-in jobs", 60);
  }
  // Rows ahead of the jobs in the desk's changes: the laptop needs several exchanges before the jobs reach it.
  for (let i = 0; i < 1200; i++) await A.call("todos:add", { key: A.KEY, title: `Desk to-do ${i}` });
  for (const row of builtins(A)) await A.call("jobs:update", { id: row._id, schedule: row.schedule });

  /** The laptop joins the desk, which freezes at once, for 80 seconds: the built-in jobs the laptop had meanwhile. */
  const joinThenFreeze = async () => {
    const pairing = await A.call<{ code: string }>("sync:pair", { key: A.KEY });
    // Both are on this machine: the code's addresses are this machine's, reached here as 127.0.0.1.
    const payload = JSON.parse(Buffer.from(pairing.code.slice("perry-sync-".length), "base64url").toString("utf8"));
    payload.a = [A.BASE];
    await B.call("sync:join", { key: B.KEY, code: `perry-sync-${Buffer.from(JSON.stringify(payload)).toString("base64url")}` });
    signal(desk.pid!, "SIGSTOP");
    frozen = desk.pid!;
    const frozenAt = Date.now();
    const seen: number[] = [];
    while (Date.now() - frozenAt < 80_000) {
      const count = builtins(B).length;
      if (seen.at(-1) !== count) seen.push(count);
      await sleep(1000);
    }
    return seen;
  };
  const seen = await joinThenFreeze();
  const most = Math.max(...seen);
  A.notes.laptopWhileDeskFrozen = { builtinJobs: seen, rowsArrived: B.rows("todos").length };
  signal(desk.pid!, "SIGCONT");
  frozen = null;
  const rows = A.rows("todos").length;
  await B.until(() => B.rows("todos").length >= rows, "the laptop to catch up", 180);
  // The desk is main: its next ticks see whatever the laptop made, and the laptop gets what the desk has.
  await sleep(75_000);
  await B.until(() => JSON.stringify(perKind(A)) === JSON.stringify(perKind(B)), "both computers to agree on the jobs", 60).catch(() => {});

  A.check("join_laptopMakesNoJobsWhileCatchingUp", most === 0, { mostBuiltinJobsOnTheLaptopWhileCatchingUp: most });
  A.check("join_oneOfEachOnTheDesk", KINDS.every((kind) => perKind(A)[kind] === 1), perKind(A));
  A.check("join_oneOfEachOnTheLaptop", KINDS.every((kind) => perKind(B)[kind] === 1), perKind(B));
  // Telegram, event triggers and wake timers are the desk's: none may start on the laptop, not even for the moment it catches up.
  const sinceJoin = B.logs.server.slice(B.logs.server.indexOf("sync: joined")).split("\n").filter((line) => /: running on this computer|: left to the main computer|sync: caught up/.test(line));
  A.check("join_laptopStartsNoMainDuties", sinceJoin.some((line) => /caught up/.test(line)) && !sinceJoin.some((line) => /running on this computer/.test(line)), sinceJoin);

  // Joined again, and the desk never comes back: the laptop has part of the group's data and leaves main duties alone,
  // until the owner stops syncing it, which needs no answer from the desk.
  type View = { enabled: boolean; devices: Array<{ name: string; here: boolean; link: { state: string } | null }> };
  const view = () => B.call<View>("sync:status", { key: B.KEY });
  await B.call("sync:leave", { key: B.KEY });
  const stranded = await joinThenFreeze();
  const during = await view();
  await B.call("sync:leave", { key: B.KEY });
  const left = await view();
  const ownAgain = await B.until(() => KINDS.every((kind) => perKind(B)[kind] === 1), "the laptop's own cron to make its jobs", 130).then(() => true, () => false);
  A.check("stranded_noMainDutiesWhileBehind", Math.max(...stranded) === 0 && during.enabled, { builtinJobs: stranded, syncOn: during.enabled, links: during.devices.filter((device) => !device.here).map((device) => device.link?.state ?? null) });
  A.check("stranded_stopSyncingRunsOnItsOwnAgain", !left.enabled && ownAgain, { syncOn: left.enabled, builtinJobs: perKind(B) });
  A.notes.laptopLog = B.logs.server.split("\n").filter((line) => /sync: (this computer|caught up)|retired a duplicate/.test(line)).slice(0, 20);
  A.notes.deskLog = A.logs.server.split("\n").filter((line) => /sync: (this computer|caught up)|retired a duplicate/.test(line)).slice(0, 20);
} catch (error) {
  A.check("completed", false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 2000));
} finally {
  if (frozen) signal(frozen, "SIGCONT");
}
const passed = await A.finish();
await B.finish();
process.exit(passed ? 0 : 1);
