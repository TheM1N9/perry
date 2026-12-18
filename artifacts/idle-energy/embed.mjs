// The sentence model's process (server/embed-worker.mjs) on its own: footprint after load, during and after a batch,
// and whether search on a fixture corpus ranks the same, for the worker at a git ref against the one in this checkout.
//
//   node artifacts/idle-energy/embed.mjs <outDir> [ref=origin/qa]
//
// Uses the model already in ~/.perry/models (copied to a temp dir, removed at the end); nothing is downloaded if it is there.
import { fork, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = resolve(process.argv[2] ?? join(REPO, "node_modules/.cache/idle-energy"));
const ref = process.argv[3] ?? "origin/qa";
const MODEL = "onnx-community/embeddinggemma-300m-ONNX";
const QUERY = "task: search result | query: ", PASSAGE = "title: none | text: ";
mkdirSync(outDir, { recursive: true });

const cacheDir = mkdtempSync(join(tmpdir(), "perry-embed-bench-"));
const cached = join(homedir(), ".perry", "models", MODEL);
if (existsSync(cached)) cpSync(cached, join(cacheDir, MODEL), { recursive: true });
// The worker at `ref`, beside the repo's node_modules so it resolves the same transformers.js.
const scratch = join(REPO, "node_modules", ".cache", "idle-energy-embed");
mkdirSync(scratch, { recursive: true });
const old = join(scratch, "embed-worker-before.mjs");
writeFileSync(old, spawnSync("git", ["show", `${ref}:server/embed-worker.mjs`], { cwd: REPO, encoding: "utf8" }).stdout);

// A fixture Brain: 192 lines across topics, and questions whose answers are known.
const topics = ["food", "family", "work", "health", "travel", "money", "home", "hobbies"];
const corpus = [
  "I'm vegetarian and avoid eggs", "My sister Asha lives in Pune", "Arjun is my manager at work", "I run on Tuesday and Thursday mornings",
  "Dentist appointment on the 3rd at 10am", "Book flights to Delhi for the wedding", "The rent is due on the first of the month", "I'm learning Telugu on weekends",
  "My bike needs a new chain", "Mum's birthday is on 12 March", "I prefer short replies", "The quarterly report is due Friday",
];
for (let i = 0; corpus.length < 192; i++) corpus.push(`Note ${i} about ${topics[i % topics.length]}: item ${i * 7 % 31} for the ${["morning", "evening", "weekend"][i % 3]} list`);
const questions = ["what do I eat?", "who is my boss?", "when do I exercise?", "where does my sister live?", "when is mum's birthday?", "what language am I studying?"];

const footprint = (pid) => {
  const match = /Footprint:\s+([\d.]+)\s+(KB|MB|GB|B)/.exec(spawnSync("footprint", [String(pid)], { encoding: "utf8" }).stdout);
  return match ? Math.round(Number(match[1]) * { B: 1 / 1048576, KB: 1 / 1024, MB: 1, GB: 1024 }[match[2]]) : null;
};

async function measure(label, file) {
  const child = fork(file, [], { stdio: ["ignore", "inherit", "inherit", "ipc"], serialization: "json" });
  let next = 0;
  const pending = new Map();
  child.on("message", (message) => {
    const done = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) done.fail(new Error(message.error));
    else done.ok(message.vectors);
  });
  // A worker that dies mid-request fails what it was asked, rather than leaving the benchmark waiting.
  child.once("exit", (code, signal) => { for (const { fail } of pending.values()) fail(new Error(`the worker ended (${signal ?? code})`)); pending.clear(); });
  const ask = (texts) => new Promise((ok, fail) => { const id = ++next; pending.set(id, { ok, fail }); child.send({ id, model: MODEL, pooling: "model", cacheDir, ...(texts ? { texts } : {}) }); });
  let peak = 0;
  const sampler = setInterval(() => { peak = Math.max(peak, footprint(child.pid) ?? 0); }, 250);
  const loadStarted = performance.now();
  await ask();
  const loadMs = Math.round(performance.now() - loadStarted);
  const afterLoad = footprint(child.pid);
  const batchStarted = performance.now();
  const vectors = [];
  for (let i = 0; i < corpus.length; i += 32) vectors.push(...await ask(corpus.slice(i, i + 32).map((text) => PASSAGE + text)));
  const batchMs = Math.round(performance.now() - batchStarted);
  const afterBatch = footprint(child.pid);
  const asked = await ask(questions.map((q) => QUERY + q));
  await new Promise((done) => setTimeout(done, 3000));
  const idle = footprint(child.pid);
  clearInterval(sampler);
  const ranks = asked.map((q) => vectors.map((v, i) => [i, v.reduce((s, x, k) => s + x * q[k], 0)]).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([i]) => i));
  const exited = new Promise((done) => child.once("exit", () => done(true)));
  const ending = performance.now();
  child.disconnect();
  const gone = await Promise.race([exited, new Promise((done) => setTimeout(() => done(false), 5000))]);
  return { label, loadMs, batchMs, footprintMb: { afterLoad, peak, afterBatch, idle }, exitsOnDisconnect: gone, exitMs: Math.round(performance.now() - ending), ranks, vectors: asked };
}

try {
  const before = await measure(`worker at ${ref}`, old);
  const after = await measure("this checkout's worker", join(REPO, "server", "embed-worker.mjs"));
  const sameRanks = before.ranks.every((r, i) => r.join() === after.ranks[i].join());
  const maxDiff = Math.max(...before.vectors.flatMap((v, i) => v.map((x, k) => Math.abs(x - after.vectors[i][k]))));
  const result = { ranAt: new Date().toISOString(), model: MODEL, lines: corpus.length, questions: questions.length,
    before: { ...before, vectors: undefined }, after: { ...after, vectors: undefined }, sameTop5: sameRanks, maxVectorDiff: maxDiff };
  writeFileSync(join(outDir, "embed.json"), `${JSON.stringify(result, null, 2)}\n`);
  for (const run of [before, after]) console.log(`${run.label}: load ${run.loadMs} ms, ${corpus.length} lines ${run.batchMs} ms, footprint MB`, run.footprintMb, `exits on disconnect: ${run.exitsOnDisconnect} (${run.exitMs} ms)`);
  console.log(`same top 5 for every question: ${sameRanks}; largest vector difference ${maxDiff.toExponential(2)}`);
} finally {
  rmSync(cacheDir, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
}
