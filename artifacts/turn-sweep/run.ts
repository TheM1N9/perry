/**
 * What recovery's 30-second sweep (convex/recovery.ts) and opening a long chat cost on a real Perry database.
 *
 *   bun artifacts/turn-sweep/run.ts <copy-of-perry.sqlite> <out.json> [rounds]
 *
 * Give it a copy, never the live file: it works on a second copy of its own in a scratch folder, which it removes.
 * Saved credentials are dropped from that copy first (they can't be opened without the owner's key, and nothing here
 * reads them). Through Perry's own Runtime it runs `recovery:sweep` `rounds` times, counting SQL statements, rows and
 * tables written each time, and times `dashboard:getChatMessages` (newest 50) on the chat with the most turns before
 * and after the sweeps. The JSON holds counts and times only, no ids or text.
 */
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [source, outArg, roundsArg = "30"] = process.argv.slice(2);
if (!source || !outArg) throw new Error("usage: bun artifacts/turn-sweep/run.ts <copy-of-perry.sqlite> <out.json> [rounds]");
const work = resolve("node_modules/.cache/perry-turn-sweep", `run-${process.pid}`);
mkdirSync(work, { recursive: true });
// The copy of the owner's data goes however the run ends.
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
const file = join(work, "perry.sqlite");
copyFileSync(source, file);
{
  const raw = new DatabaseSync(file);
  raw.exec("DROP TABLE IF EXISTS _credential_encryption");
  for (const table of ["vault", "secrets"]) {
    if (!raw.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(`doc_${table}`)) continue;
    raw.exec(`DELETE FROM _ids WHERE tbl = '${table}'; DELETE FROM "doc_${table}";`);
  }
  raw.close();
}
process.env.PERRY_HOME = join(work, "home");
process.env.DASHBOARD_KEY = "turn-sweep-dashboard-key-0123456789abcdef";
process.env.PERRY_CREDENTIAL_KEY = "66".repeat(32);
globalThis.fetch = (async () => { throw new Error("Network blocked in the turn-sweep run"); }) as unknown as typeof fetch;

// Every statement run on the connection, and the rows it gave back.
const counters = { statements: 0, rows: 0 };
const sql = new DatabaseSync(file);
const prepare = sql.prepare.bind(sql);
(sql as unknown as { prepare: (text: string) => unknown }).prepare = (text: string) => new Proxy(prepare(text), {
  get(target, property) {
    const value = Reflect.get(target, property, target);
    if (typeof value !== "function") return value;
    if (property === "get") return (...args: unknown[]) => { counters.statements++; const row = value.apply(target, args); if (row) counters.rows++; return row; };
    if (property === "all") return (...args: unknown[]) => { counters.statements++; const rows = value.apply(target, args) as unknown[]; counters.rows += rows.length; return rows; };
    if (property === "run") return (...args: unknown[]) => { counters.statements++; return value.apply(target, args); };
    if (property === "iterate") return (...args: unknown[]) => {
      counters.statements++;
      const iterator = value.apply(target, args) as IterableIterator<unknown>;
      return {
        [Symbol.iterator]() { return this; },
        next() { const step = iterator.next(); if (!step.done) counters.rows++; return step; },
        return(v?: unknown) { return iterator.return?.(v) ?? { done: true, value: v }; },
      };
    };
    return value.bind(target);
  },
});

const [{ Runtime }, { default: schema }, { modules }] = await Promise.all([
  import("../../server/runtime"), import("../../convex/schema"), import("../../server/modules"),
]);
const round = (value: number) => Number(value.toFixed(2));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const turnBytes = () => {
  const row = sql.prepare("SELECT count(*) AS n, coalesce(sum(length(doc)), 0) AS bytes FROM doc_codexTurns").get() as { n: number; bytes: number };
  return { turns: row.n, mb: round(row.bytes / 1048576) };
};
const before = turnBytes();
let started = performance.now();
const runtime = new Runtime(sql, schema as never, modules, { storageDir: join(work, "storage") });
const openMs = round(performance.now() - started);
let written = 0;
runtime.events.on("change", (tables: string[]) => { written += tables.length; });

const longest = sql.prepare("SELECT json_extract(doc, '$.conversationId') AS chat, count(*) AS n FROM doc_codexTurns GROUP BY chat ORDER BY n DESC LIMIT 1").get() as { chat: string; n: number } | undefined;
async function openChat() {
  if (!longest) return null;
  const times: number[] = [];
  for (let i = 0; i < 12; i++) {
    started = performance.now();
    await runtime.runQuery("dashboard:getChatMessages", { key: process.env.DASHBOARD_KEY, id: longest.chat, paginationOpts: { numItems: 50, cursor: null } });
    times.push(performance.now() - started);
  }
  return round(median(times.slice(2)));
}

const chatBefore = await openChat();
const sweeps: Array<{ ms: number; statements: number; rows: number; tablesWritten: number }> = [];
for (let i = 0; i < Number(roundsArg); i++) {
  counters.statements = 0; counters.rows = 0; written = 0;
  started = performance.now();
  await runtime.runMutation("recovery:sweep", {}, { internal: true });
  sweeps.push({ ms: round(performance.now() - started), statements: counters.statements, rows: counters.rows, tablesWritten: written });
}
const chatAfter = await openChat();
const last = sweeps.slice(-10);
const result = {
  runtime: process.versions.bun ? `bun ${process.versions.bun}` : `node ${process.version}`,
  at: new Date().toISOString(),
  openMs,
  before,
  after: turnBytes(),
  longestChatTurns: longest?.n ?? 0,
  getChatMessagesNewest50Ms: { beforeSweeps: chatBefore, afterSweeps: chatAfter },
  sweepSteady: { p50Ms: median(last.map((s) => s.ms)), statements: last.at(-1)?.statements, rows: last.at(-1)?.rows, tablesWritten: last.at(-1)?.tablesWritten },
  sweepsWhileClearing: sweeps.filter((s) => s.tablesWritten > 0).length,
  sweeps,
};
await runtime.stop();
sql.close();
rmSync(work, { recursive: true, force: true });
writeFileSync(resolve(outArg), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify({ ...result, sweeps: undefined }, null, 2));
