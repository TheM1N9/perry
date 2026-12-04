/**
 * What each turn sends an engine, turn after turn, in scripted chats (reply-speed streams S1, S2, S4).
 *
 *   bun artifacts/prompt-speed/run.ts <outDir> [label]
 *
 * In process, on a throwaway home: Perry's real functions over SQLite, a fake
 * runner on Claude Code that claims each turn, reports its session and finishes
 * it, as runner/index.ts does; no engine, no network. Embeddings are a fixture.
 * Writes <outDir>/<label>.json: per turn, the hash and size of the instructions
 * (the system prompt a kept `claude` process is keyed on), the bytes of About me
 * and of the pinned memory it carried, and which pinned sections went.
 *
 * The scenario, and what each step must show:
 *  1. A new chat's first turn: About me and every pinned section (S-a).
 *  2. Nothing changed: no About me, no pinned section (S1).
 *  3. A fact added to Things to remember › Work: only that section (S1).
 *  4. A preference saved while a turn runs (S-b): that turn is unchanged;
 *  5. the next carries About me as a message, and the instructions hash is the
 *     same as turn 1's, so a kept process is not restarted (S2).
 *  6. /compact, then a turn: everything again (S-a).
 *  7. Another model on the same engine: everything again (S-a).
 *  8. Nothing changed: nothing again.
 *  9. The session lost and replaced mid-turn (an engine that could not resume
 *     it): the next turn gets everything again, not a diff the new session lacks.
 * 10. A second new chat: everything (S-a).
 * Plus S4: Perry's MCP tools/list marks the core tools anthropic/alwaysLoad, and only those.
 */
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";

const [, , outArg, label = "run"] = process.argv;
const out = resolve(outArg ?? "artifacts/prompt-speed/out");
mkdirSync(out, { recursive: true });
const scratch = resolve("node_modules/.cache/perry-prompt-speed", `run-${Date.now()}`);
mkdirSync(scratch, { recursive: true });
process.env.PERRY_HOME = join(scratch, "home");
process.env.DASHBOARD_KEY = "prompt-speed-synthetic";
process.env.PERRY_CREDENTIAL_KEY = "55".repeat(32);
process.env.PERRY_EMBED_MODEL = "prompt-speed-fixture";
const globals = globalThis as unknown as { __perryEmbedders: Map<string, Promise<(texts: string[]) => Promise<number[][]>>>; __perryEmbeddersReady: Set<string> };
globals.__perryEmbedders = new Map([["prompt-speed-fixture", Promise.resolve(async (texts: string[]) => texts.map(() => [1, 0]))]]);
globals.__perryEmbeddersReady = new Set(["prompt-speed-fixture"]);
globalThis.fetch = (async () => { throw new Error("Network blocked in the prompt-speed fixture"); }) as unknown as typeof fetch;

const [{ Runtime }, { default: schema }, { modules }, { default: http }] = await Promise.all([
  import("../../server/runtime"), import("../../convex/schema"), import("../../server/modules"), import("../../convex/http"),
]);
const sql = new DatabaseSync(join(scratch, "fixture.sqlite"));
const rt = new Runtime(sql, schema as never, modules, { storageDir: join(scratch, "storage"), http: http as never });
await rt.stop();
const db = rt.store;
type Row = Record<string, unknown> & { _id: string };
const call = async <T = unknown>(path: string, args: object = {}) => (await rt.call(path, args, { internal: true })).value as T;
const key = process.env.DASHBOARD_KEY;
const token = "prompt-speed-fake-runner";
const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const bytes = (text: string) => Buffer.byteLength(text, "utf8");

await rt.exclusive(() => {
  db.insert("installation", { defaultEngine: "claude", onboarding: "skipped", createdAt: Date.now() });
  db.insert("runners", {
    name: "Fake runner", token, createdAt: Date.now(), lastSeenAt: Date.now(),
    engines: [{ kind: "claude", installed: true, signedIn: true, auth: {}, updatedAt: Date.now(), models: [
      { id: "claude-a", name: "Model A", isDefault: true }, { id: "claude-b", name: "Model B", isDefault: false },
    ] }],
  });
});

// The owner's memory: About me, and Things to remember with a few sections of some size.
await call("dashboard:saveUserMd", { key, text: "# About me\n\nI am Asha, a product designer in Pune. I run before work and keep evenings free for my daughter Mira." });
const remember = (text: string, section: string) => call("memories:add", { text, tags: [], source: "dashboard", kind: "core", section, by: "owner" });
for (let i = 1; i <= 12; i++) await remember(`Colleague ${i}: works on the payments team, prefers async updates and written specs over meetings (${"detail ".repeat(6).trim()}).`, "People");
for (let i = 1; i <= 12; i++) await remember(`Work fact ${i}: the design system migration milestone ${i} is due in week ${i + 40}, owned with the platform team.`, "Work");
for (let i = 1; i <= 8; i++) await remember(`Health fact ${i}: physio exercise ${i} twice a day for the left knee, ten reps, slow on the way down.`, "Health");

const handled = new Set<string>();
/** Runs what the backend scheduled for turns (brain.handleTurn), as its scheduler would. */
async function drain() {
  for (let round = 0; round < 5; round++) {
    const due = (sql.prepare("SELECT id, args FROM _scheduled WHERE name = 'brain:handleTurn'").all() as Array<{ id: string; args: string }>).filter((row) => !handled.has(row.id));
    if (!due.length) return;
    for (const row of due) {
      handled.add(row.id);
      const args = JSON.parse(row.args) as unknown[];
      await call("brain:handleTurn", Array.isArray(args) ? args[0] as object : args);
    }
  }
}
const turnsOf = async (chat: string) => ((await db.query("codexTurns").collect()) as Row[]).filter((turn) => turn.conversationId === chat);
const queued = async (chat: string) => (await turnsOf(chat)).find((turn) => turn.status === "queued");
/** Claims the chat's queued turn as the runner would: a new session is reported, as Claude Code's is (runner/engines/claude.ts). */
async function claim(chat: string, replace?: string) {
  const turn = await queued(chat);
  if (!turn) throw new Error("No turn queued");
  const claimed = await call<Row & { resumeCursor?: string } | null>("codex:claimTurn", { token, id: turn._id });
  if (!claimed) throw new Error("Could not claim the turn");
  if (!claimed.resumeCursor) await call("codex:setResume", { token, id: turn._id, cursor: `session-${turn._id}` });
  if (replace) await call("codex:setResume", { token, id: turn._id, cursor: replace, replaces: claimed.resumeCursor });
  return turn._id;
}
async function finish(id: string, extra: object = {}) {
  await call("codex:finishTurn", { token, id, response: "OK.", ...extra });
  await call("codex:finalizeTurn", { id });
}

type Sent = { step: string; turn: number; instructionsHash: string; instructionsBytes: number; aboutBytes: number; aboutIn: "instructions" | "message" | "none"; pinnedBytes: number; recalledBytes: number; sections: string[] };
const sent: Sent[] = [];
let count = 0;
/** What a turn carried: About me wherever it went, and the pinned part of the recalled-memory block. */
function measure(step: string, turn: Row): Sent {
  const instructions = String(turn.instructions ?? "");
  const recalled = String(turn.recalled ?? "");
  const aboutInInstructions = instructions.match(/## (About me|About the owner) \(USER\.md[\s\S]*$/)?.[0] ?? "";
  const aboutMessage = recalled.match(/# About the owner\n[\s\S]*?(?=\n\n# |$)/)?.[0] ?? "";
  const memory = recalled.match(/# Recalled memory\n[\s\S]*?(?=\n\n# |$)/)?.[0] ?? "";
  const parts = memory.split(/\n\n(?=## )/).slice(1).filter((part) => !/^## (From pinned sections sent condensed|Possibly relevant)/.test(part));
  const sections = parts.filter((part) => !/^## (Pinned memory: what changed|No longer pinned)/.test(part)).flatMap((part) => {
    const title = part.split("\n")[0].replace(/^## /, "").replace(/ \(id [^)]*\)/, "");
    const named = [...part.matchAll(/^### (.+)$/gm)].map((match) => `${title} › ${match[1]}`);
    return named.length ? named : [title];
  });
  return {
    step, turn: ++count, instructionsHash: hash(instructions), instructionsBytes: bytes(instructions),
    aboutBytes: bytes(aboutInInstructions || aboutMessage), aboutIn: aboutInInstructions ? "instructions" : aboutMessage ? "message" : "none",
    pinnedBytes: parts.reduce((sum, part) => sum + bytes(part), 0), recalledBytes: bytes(recalled), sections,
  };
}
/** One owner message in the chat, through the dashboard's send, to the end of its turn. */
async function turn(chat: string, step: string, during?: () => Promise<void>, replace?: string) {
  await call("dashboard:sendChat", { key, id: chat, text: `Scripted message ${count + 1}: what is on my plate today?` });
  await drain();
  const id = await claim(chat, replace);
  if (during) await during();
  const row = db.get(id) as Row;
  sent.push(measure(step, row));
  await finish(id);
}

const checks: Record<string, boolean> = {};
const check = (name: string, pass: boolean) => { checks[name] = pass; console.log(`${pass ? "PASS" : "FAIL"} ${name}`); };
let failure: string | undefined;
try {
  const chat = await call<string>("dashboard:createChat", { key });
  await turn(chat, "1. new chat");
  await turn(chat, "2. nothing changed");
  await remember("Work fact 13: the launch review moved to Thursday 10:00.", "Work");
  await turn(chat, "3. one fact added to Work");
  await turn(chat, "4. preference saved during this turn", async () => {
    await call("memories:add", { text: "Reply in short bullet points, never more than five.", tags: [], source: "dashboard", kind: "profile", by: "owner" });
  });
  await turn(chat, "5. the turn after it");
  // /compact: the runner compacts the session and says so (runner/index.ts).
  const compact = await call<string | null>("codex:requestCompact", { conversationId: chat });
  if (!compact) throw new Error("Nothing to compact");
  await call("codex:claimTurn", { token, id: compact });
  await call("codex:finishTurn", { token, id: compact, response: "Compacted.", compacted: true });
  await call("codex:finalizeTurn", { id: compact });
  await turn(chat, "6. after /compact");
  await call("dashboard:setChatModel", { key, id: chat, model: "claude-b", engine: "claude" });
  await turn(chat, "7. another model, same engine");
  await turn(chat, "8. nothing changed");
  await turn(chat, "9. session replaced during this turn", undefined, "session-replacement");
  await turn(chat, "10. the turn after it");
  const other = await call<string>("dashboard:createChat", { key });
  await turn(other, "11. a second new chat");

  // S4: what Perry's MCP server lists for a running owner turn.
  await call("dashboard:sendChat", { key, id: other, text: "Scripted: list tools" });
  await drain();
  const listing = await queued(other);
  const claimed = await call<Row & { mcpGrant: string }>("codex:claimTurn", { token, id: listing!._id });
  const response = await rt.runHttp("/mcp", new Request("http://fixture.local/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-perry-turn": listing!._id, "x-perry-grant": claimed.mcpGrant, "x-perry-chat": other },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  }));
  const tools = ((await response.json()) as { result?: { tools: Array<{ name: string; description: string; inputSchema: unknown; _meta?: Record<string, unknown> }> } }).result?.tools ?? [];
  await finish(listing!._id);
  const loaded = tools.filter((tool) => tool._meta?.["anthropic/alwaysLoad"] === true);
  const size = (list: typeof tools) => list.reduce((sum, tool) => sum + bytes(JSON.stringify({ name: tool.name, description: tool.description, input_schema: tool.inputSchema })), 0);
  const tooling = { listed: tools.length, alwaysLoaded: Object.fromEntries(loaded.map((tool) => [tool.name, size([tool])])), alwaysLoadedBytes: size(loaded), allBytes: size(tools), deferred: Object.fromEntries(tools.filter((tool) => !loaded.includes(tool)).map((tool) => [tool.name, size([tool])])) };

  const at = (n: number) => sent[n - 1];
  const full = (s: Sent) => s.aboutBytes > 0 && s.sections.length >= 3;
  const none = (s: Sent) => s.aboutBytes === 0 && s.pinnedBytes === 0;
  check("1 new chat: About me and every pinned section", full(at(1)));
  check("2 nothing changed: nothing pinned resent", none(at(2)));
  check("3 one fact added: only Things to remember › Work", at(3).sections.length === 1 && at(3).sections[0] === "Things to remember › Work" && at(3).aboutBytes === 0);
  check("4 preference saved mid-turn: that turn unchanged", none(at(4)));
  check("5 next turn: About me as a message, nothing else", at(5).aboutIn === "message" && at(5).pinnedBytes === 0);
  check("5 instructions the same as turn 1 (no restart of a kept claude)", new Set(sent.slice(0, 10).map((s) => s.instructionsHash)).size === 1);
  check("6 after /compact: everything again", full(at(6)));
  check("7 another model: everything again", full(at(7)));
  check("8 nothing changed: nothing again", none(at(8)));
  check("10 after a replaced session: everything again", full(at(10)));
  check("11 a second new chat: everything", full(at(11)));
  check("S4 core tools marked alwaysLoad, the rest deferred", loaded.length >= 10 && loaded.length < tools.length && ["remember", "recall", "brain_read", "share_file"].every((name) => loaded.some((tool) => tool.name === name)));
  writeFileSync(join(out, `${label}.json`), `${JSON.stringify({ label, sent, tooling, checks }, null, 2)}\n`);
} catch (error) {
  failure = error instanceof Error ? error.stack ?? error.message : String(error);
  writeFileSync(join(out, `${label}.json`), `${JSON.stringify({ label, sent, failure, checks }, null, 2)}\n`);
} finally {
  sql.close();
  rmSync(scratch, { recursive: true, force: true });
}
console.table(sent.map(({ step, instructionsHash, instructionsBytes, aboutIn, aboutBytes, pinnedBytes, recalledBytes, sections }) => ({ step, instructionsHash, instructionsBytes, aboutIn, aboutBytes, pinnedBytes, recalledBytes, sections: sections.length })));
if (failure) console.error(failure);
console.log(`wrote ${join(out, `${label}.json`)}`);
process.exit(failure || Object.values(checks).some((pass) => !pass) ? 1 : 0);
