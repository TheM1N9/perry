/**
 * Screenshots of the real dashboard for the landing page (site/public/v7/shot-*.png). Starts a throwaway Perry
 * (its own temp home, its own port, no owner data), seeds it with made-up content, and captures Board, Brain and a
 * meeting in the light theme with headless Chrome. Run from the repo root after `pnpm build`:
 *   bun artifacts/landing-shots/run.ts
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { perry, sleep } from "../engine-acp/harness";

const OUT = resolve(process.argv[2] ?? "site/public/v7");
const FOLD = "perry.board.done-open";
mkdirSync(OUT, { recursive: true });

const app = await perry({ name: "landing", outDir: join(tmpdir(), "perry-landing-shots"), engine: null, host: "127.0.0.1", runnerEnv: () => ({}), env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "" } });
const { BASE, KEY, until, sql } = app;
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;

app.start("server");
await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
await call("dashboard:skipOnboarding", { key: KEY });
await until(async () => sql<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE name = 'doc_tasks'`)[0]?.n === 1, "Perry's tables", 60);

// ── Seeding: documents as Perry keeps them (server/db.ts: _ids, doc_<table>) ──
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const newId = () => Array.from({ length: 26 }, () => ALPHABET[Math.floor(Math.random() * 32)]).join("");
const statements: Array<[string, Array<string | number>]> = [];
function put(table: string, doc: Record<string, unknown>, id = newId()): string {
  const fields = Object.fromEntries(Object.entries(doc).filter(([, value]) => value !== undefined));
  statements.push(["INSERT INTO _ids (id, tbl) VALUES (?, ?)", [id, table]]);
  statements.push([`INSERT INTO "doc_${table}" (_id, _creationTime, doc) VALUES (?, ?, ?)`, [id, Number(doc.createdAt ?? doc.startedAt ?? Date.now()) + Math.random(), JSON.stringify(fields)]]);
  return id;
}
function flush() {
  const script = `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1]); db.exec("PRAGMA busy_timeout = 5000"); db.exec("BEGIN");
for (const [s, p] of JSON.parse(require("node:fs").readFileSync(0, "utf8"))) db.prepare(s).run(...p); db.exec("COMMIT");`;
  const ran = spawnSync("node", ["-e", script, join(app.home, "perry.sqlite")], { input: JSON.stringify(statements.splice(0)), encoding: "utf8" });
  if (ran.status !== 0) throw new Error(`seed: ${ran.stderr}`);
}

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, now = Date.now();
const chat = (title: string, at: number, taskId?: string) => {
  const threadId = put("agentThreads", { title });
  return { id: put("conversations", { externalId: `web:${newId()}`, threadId, channel: "web", title, lastMessageAt: at, createdAt: at, access: "supervised", taskId }), threadId };
};
let order = 0;
const say = (threadId: string, role: "user" | "assistant", text: string) => put("agentMessages", { threadId, userId: "web:dashboard", order: order++, message: { role, content: text }, text, createdAt: now - 40 * MIN + order * MIN });
const task = (doc: Record<string, unknown>) => put("tasks", { plan: [], prompt: `${String(doc.title)}.`, createdAt: now - DAY, updatedAt: now - HOUR, ...doc });
const step = (title: string, status: "pending" | "active" | "done") => ({ title, status });

// Board
const venue = chat("Venue for the launch", now - 40 * MIN);
task({ title: "Reply to the venue", origin: venue.id, status: "blocked", decision: { version: "v1", dueAt: now + 2 * DAY, attempts: 0 },
  question: "Dana needs the venue confirmed by Friday, and your calendar is free on the 14th. Should I send this reply?\n\n“Hi Dana, the 14th works for us. Could we have the room from 6?”", createdAt: now - 50 * MIN, updatedAt: now - 40 * MIN });
task({ title: "Renew your passport", status: "blocked", decision: { version: "v2", dueAt: now + 5 * DAY, attempts: 0 }, question: "Your passport expires in five weeks. Want me to book the earliest renewal appointment?", createdAt: now - 3 * HOUR, updatedAt: now - 3 * HOUR });
const crm = chat("Compare CRMs", now - 30 * MIN);
const crmRun = put("runs", { conversationId: crm.id, prompt: "Compare three CRMs for the team", status: "ok", startedAt: now - 40 * MIN, finishedAt: now - 5 * MIN, summary: "Attio fits best" });
task({ title: "Compare three CRMs for the team", conversationId: crm.id, status: "blocked", result: "Attio fits best: it works with Gmail, costs €29 a seat, and reviewers like its search. HubSpot is stronger but three times the price.",
  completion: { version: "r1", turnId: newId(), runId: crmRun, createdAt: now - 5 * MIN }, plan: [step("List what the team needs", "done"), step("Price HubSpot, Attio and Pipedrive", "done"), step("Check each works with Gmail", "done"), step("Write a recommendation", "done")], createdAt: now - 2 * HOUR, updatedAt: now - 5 * MIN });
task({ title: "Weekly invoice rollup", status: "queued", waiting: { until: now + 2 * HOUR, why: "Runs every Friday at 16:00." }, createdAt: now - HOUR, updatedAt: now - 10 * MIN });
task({ title: "Tidy the Downloads folder", status: "done", result: "Sorted 212 files into Invoices, Screenshots, Installers and Photos. Nothing deleted.", createdAt: now - 6 * HOUR, updatedAt: now - 5 * HOUR });
task({ title: "Morning brief", status: "done", result: "Two meetings today and one deadline: the press note on the 12th.", createdAt: now - 9 * HOUR, updatedAt: now - 8 * HOUR });
task({ title: "Find flights to Lisbon", status: "done", result: "TAP on Thursday at 08:40, aisle seat 14C, €212. Held until 18:00.", createdAt: now - DAY, updatedAt: now - 20 * HOUR });

// Brain: pages that link to each other, as the map draws them
const ids: Record<string, string> = {};
for (const name of ["about", "remember", "flights", "dana", "sam", "priya", "launch", "lisbon", "hotels", "vegetarian"]) ids[name] = newId();
const link = (key: string, title: string) => `[${title}](/brain/${ids[key]})`;
const page = (key: string, title: string, content: string, extra: Record<string, unknown> = {}) =>
  put("notes", { title, content, revision: 1, search: `${title}\n${content}`, by: "assistant", createdAt: now - 3 * DAY, updatedAt: now - HOUR, ...extra }, ids[key]);
const launchProject = put("projects", { name: "Launch video", instructions: "", createdAt: now - 10 * DAY, updatedAt: now - DAY });
const lisbonProject = put("projects", { name: "Lisbon trip", instructions: "", createdAt: now - 8 * DAY, updatedAt: now - DAY });
page("about", "About me", `- Prefers short replies.\n- ${link("vegetarian", "Vegetarian")}.\n- Works with ${link("dana", "Dana")} and ${link("sam", "Sam")} on the ${link("launch", "launch video")}.\n- Flying preferences are in ${link("flights", "Flight preferences")}.`, { kind: "about" });
page("remember", "Things to remember", `- ${link("flights", "Aisle seats")}, near the front.\n- The press note goes out on the 12th.\n- Budget for ${link("lisbon", "Lisbon")} is €900.`, { kind: "remember" });
page("flights", "Flight preferences", `- Prefers an aisle seat, near the front.\n- Usually flies TAP to ${link("lisbon", "Lisbon")}.\n- ${link("vegetarian", "Vegetarian")} meal when it's offered.`);
page("dana", "Dana", `- Runs marketing for the ${link("launch", "launch")}.\n- Prefers a call over long email threads.\n- Wants the press note out on the 12th.\n- Introduced ${link("priya", "Priya")} for hiring.`, { kind: "person", person: "dana" });
page("sam", "Sam", `- Owns the QA plan for the ${link("launch", "launch")}.\n- Draft due Friday.`, { kind: "person", person: "sam" });
page("priya", "Priya", `- Candidate for the design role, via ${link("dana", "Dana")}.`, { kind: "person", person: "priya" });
page("launch", "Launch video", `Rendering on the Gaming PC. ${link("dana", "Dana")} has the press note; ${link("sam", "Sam")} has QA.`, { projectId: launchProject });
page("lisbon", "Lisbon trip", `Thursday to Sunday. ${link("hotels", "Hotel shortlist")} and ${link("flights", "flights")}.`, { projectId: lisbonProject });
page("hotels", "Hotel shortlist", `Four places in Alfama under €140 a night. See ${link("lisbon", "Lisbon trip")}.`, { projectId: lisbonProject });
page("vegetarian", "Vegetarian", "Vegetarian, not vegan. Likes Portuguese food.");
for (let i = 0; i < 9; i++) {
  const day = new Date(now - (i + 1) * DAY).toISOString().slice(0, 10);
  const about = [["launch", "launch video"], ["dana", "Dana"], ["lisbon", "Lisbon"], ["sam", "Sam"], ["about", "me"]][i % 5];
  put("notes", { title: day, content: `- Talked about the ${link(about[0], about[1])}.`, revision: 1, search: day, by: "job", kind: "journal", day, createdAt: now - (i + 1) * DAY, updatedAt: now - (i + 1) * DAY });
}

// A meeting, written up
const writeup = put("notes", { title: "Launch sync", revision: 2, by: "assistant", createdAt: now - 2 * HOUR, updatedAt: now - 90 * MIN,
  search: "Launch sync", content: "## Summary\nThe launch moves to the 14th if QA signs off on Monday. The press note goes out on the 12th.\n\n## Decisions\n- Launch on the 14th, pending QA.\n- Press note on the 12th.\n\n## Action items\n- [ ] Sam: QA plan draft by Friday\n- [ ] Dana: press note, Dec 12\n- [ ] You: confirm the launch date on Monday" });
const meeting = put("meetings", { title: "Launch sync", status: "done", noteId: writeup, startedAt: now - 2 * HOUR, endedAt: now - 2 * HOUR + 23 * MIN, aliveAt: now - 2 * HOUR + 23 * MIN,
  heard: { mic: true, system: true }, segments: 6, named: true, attendees: ["Dana", "Sam", "Jo"], writtenRevision: 2, writtenAt: now - 90 * MIN,
  actions: [{ text: "QA plan draft by Friday", owner: "Sam" }, { text: "Press note, Dec 12", owner: "Dana" }, { text: "Confirm the launch date on Monday", owner: "You" }] });
[["them", "Can we move the launch to the 14th?"], ["you", "Only if QA signs off on Monday."], ["them", "I'll own the QA plan. Draft by Friday."], ["them", "Then the press note goes out on the 12th."], ["you", "Works for me. Let's lock it on Monday."], ["them", "Great, I'll send the invite."]]
  .forEach(([source, text], seq) => put("meetingSegments", { meetingId: meeting, seq, source, startMs: seq * 9000, endMs: seq * 9000 + 7000, text }));

// A chat
say(venue.threadId, "user", "Did Dana get back about the venue?");
say(venue.threadId, "assistant", "Yes. Dana needs it confirmed by Friday. Your calendar is free on the 14th, so I drafted a reply:\n\n> Hi Dana, the 14th works for us. Could we have the room from 6?\n\nWant me to send it?");
say(venue.threadId, "user", "Send it. And remind me Thursday to pay the deposit.");
say(venue.threadId, "assistant", "Sent. I'll remind you on Thursday at 10:00 to pay the deposit.");
flush();

// ── Screenshots ──
const port = 9500 + Math.floor(Math.random() * 300);
const profile = join(tmpdir(), `perry-landing-chrome-${port}`);
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", `--remote-debugging-port=${port}`, "--hide-scrollbars", "--window-size=1440,900", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
let target: { webSocketDebuggerUrl: string } | undefined;
for (let i = 0; i < 60 && !target; i++) { await sleep(250); try { target = ((await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>).find((t) => t.type === "page"); } catch { /* not up yet */ } }
const ws = new WebSocket(target!.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let n = 0;
const pending = new Map<number, (v: any) => void>();
ws.addEventListener("message", (e) => { const m = JSON.parse(String(e.data)); pending.get(m.id)?.(m.result); });
const send = (method: string, params: object = {}) => new Promise<any>((r) => { const id = ++n; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }, { name: "prefers-reduced-motion", value: "reduce" }] });
await send("Page.navigate", { url: `${BASE}/#key=${encodeURIComponent(KEY)}` });
await sleep(5000);
await send("Runtime.evaluate", { expression: `localStorage.setItem("perry.theme", "light"); localStorage.setItem(FOLD_KEY, "1")`.replace("FOLD_KEY", JSON.stringify(FOLD)) });

const shots: Array<[string, string]> = [["board", "/board"], ["brain", "/brain?view=map"], ["meeting", `/meetings/${meeting}`]];
for (const [name, path] of shots) {
  await send("Page.navigate", { url: `${BASE}${path}` });
  await sleep(6000);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `shot-${name}.png`), Buffer.from(shot.data, "base64"));
  console.log("shot", name);
}
ws.close();
chrome.kill();
await sleep(500);
rmSync(profile, { recursive: true, force: true });
await app.finish();
console.log("done", OUT);
process.exit(0);
