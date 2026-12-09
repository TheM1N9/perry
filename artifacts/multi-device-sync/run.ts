// Failure inventory: failure-cases.md (written first). Two real Perry servers from the production build,
// each with its own PERRY_HOME, port, dashboard key and runner, synced with each other over HTTP the way
// two computers are. The runners drive the fake ACP agent as Grok Build (no model or provider is called);
// the connector preload blocks outside network. Nothing touches the owner's own Perry.
//
//   pnpm build
//   node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/multi-device-sync/run.ts <outDir>
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";
import { keyFrom, open, seal } from "../../server/sync/crypto";
import { singletonId } from "../../server/sync/core";

const outDir = process.argv[2];
if (!outDir) throw new Error("usage: node … artifacts/multi-device-sync/run.ts <outDir>");
const preload = pathToFileURL(join(REPO, "artifacts/connector-details/preload.mjs")).href;
// PERRY_HOST: each server listens on the network, as the two computers' own do when the owner lets them in.
const env = {
  PERRY_HOST: "0.0.0.0", PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${preload}`,
};
const fake = (home: string) => {
  const dir = join(home, "fake-grok");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "grok-signed-in"), "yes");
  return { PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, FAKE_ACP_HOME: dir, CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") };
};
const A = await perry({ name: "sync-desk", outDir: join(outDir, "desk"), engine: "grok", runnerEnv: fake, env });
const B = await perry({ name: "sync-laptop", outDir: join(outDir, "laptop"), engine: "grok", runnerEnv: fake, env });
// Two computers, by name: as on two machines, each runner is called what its computer is.
writeFileSync(join(A.home, "runner.json"), JSON.stringify({ name: "Desk" }));
writeFileSync(join(B.home, "runner.json"), JSON.stringify({ name: "Laptop" }));

const checks: Record<string, boolean> = {};
const notes: Record<string, unknown> = {};
const step = async (name: string, run: () => Promise<unknown>) => {
  try { const note = await run(); checks[name] = true; if (note !== undefined) notes[name] = note; console.log(`ok   ${name}`); }
  catch (error) { checks[name] = false; notes[name] = String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 2000); console.log(`FAIL ${name}: ${String(error).slice(0, 400)}`); }
};
const until = async (what: string, test: () => Promise<boolean> | boolean, seconds = 30) => {
  for (let i = 0; i < seconds * 4; i++) { if (await Promise.resolve().then(test).catch(() => false)) return; await sleep(250); }
  throw new Error(`timed out: ${what}`);
};
type Perry = typeof A;
const todo = (p: Perry, title: string) => p.rows("todos").find((row) => row.title === title);
const status = (p: Perry) => p.call<{ enabled: boolean; device: string; devices: Array<{ device: string; name: string; here: boolean; main: boolean; actingMain: boolean; link: { state: string; detail?: string } | null }> }>("sync:status", { key: p.KEY });
/** Equal as documents: the same fields and values, whatever order a merge wrote them in. */
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => x.localeCompare(y)).map(([key, item]) => [key, canonical(item)])) : value;
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const device = (p: Perry) => p.sql<{ value: string }>("SELECT value FROM _sync_state WHERE key = 'device'")[0]?.value;
const upload = async (p: Perry, bytes: Buffer, type: string) => {
  const url = await p.call<string>("dashboard:generateUploadUrl", { key: p.KEY });
  const response = await fetch(`${p.BASE}${url}`, { method: "POST", headers: { "content-type": type }, body: new Uint8Array(bytes) });
  return (await response.json() as { storageId: string }).storageId;
};
const ownerUpload = async (p: Perry, bytes: Buffer, name: string) => {
  const response = await fetch(`${p.BASE}/api/media`, { method: "POST", headers: { cookie: `perry_media=${p.KEY}`, "x-file-name": name, origin: p.BASE }, body: new Uint8Array(bytes) });
  if (!response.ok) throw new Error(`upload: ${response.status} ${await response.text()}`);
  return (await response.json() as { path: string }).path;
};
const media = async (p: Perry, path: string) => {
  const response = await fetch(`${p.BASE}${path}`, { headers: { cookie: `perry_media=${p.KEY}` } });
  if (!response.ok) { notes[`media ${path}`] = `${response.status} ${(await response.text()).slice(0, 200)}`; return null; }
  return Buffer.from(await response.arrayBuffer());
};
/** Where two computers' copies of a table differ, for the record when they should not. */
const diff = (table: string) => {
  const a = new Map(A.rows(table).map((row) => [row._id, row])), b = new Map(B.rows(table).map((row) => [row._id, row]));
  const out: Array<Record<string, unknown>> = [];
  for (const id of new Set([...a.keys(), ...b.keys()])) if (!same(a.get(id), b.get(id))) out.push({ id, desk: a.get(id) ?? null, laptop: b.get(id) ?? null });
  return out;
};
const converged = async (table: string, seconds: number) => {
  try { await until(`converged ${table}`, () => diff(table).length === 0, seconds); }
  catch (error) { notes[`diff ${table}`] = diff(table); throw error; }
};

let passed = false;
// A folder of the desk's outside its Perry folder, removed at the end.
const outsideDir = mkdtempSync(join(A.home, "..", "sync-outside-"));
let serverA: ReturnType<typeof A.start> | null = null;
try {
  serverA = A.start("server");
  B.start("server");
  for (const p of [A, B]) await p.until(() => fetch(`${p.BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "production server", 120);
  for (const p of [A, B]) p.start("runner");
  for (const p of [A, B]) await p.until(async () => (await p.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "runner online with Grok", 120);
  // And done starting: it checks in long before it says so. A runner still starting when the laptop joins meets
  // its replaced token halfway through its start and stops, instead of seeing the new connection and restarting
  // (failure-cases.md, 18), and the laptop has no runner for the rest of the replay.
  for (const p of [A, B]) await p.until(() => p.logs.runner.includes("connected."), "runner done starting", 120);
  notes.build = readFileSync(join(REPO, ".next/BUILD_ID"), "utf8").trim();

  // --- Before pairing: each computer has its own Perry --------------------------------------
  const deskTodos = { keep: await A.call<string>("todos:add", { key: A.KEY, title: "Desk: keep" }), fields: await A.call<string>("todos:add", { key: A.KEY, title: "Desk: two fields" }), gone: await A.call<string>("todos:add", { key: A.KEY, title: "Desk: deleted vs edited" }), clash: await A.call<string>("todos:add", { key: A.KEY, title: "Desk: same field" }) };
  await A.call("notes:jot", { key: A.KEY, text: "Desk note that must reach the laptop" });
  await A.call("secrets:set", { name: "GEMINI_API_KEY", value: "desk-secret-value-1234" });
  const chat = await A.call<string>("dashboard:createChat", { key: A.KEY });
  const stored = Buffer.from(`stored file ${Date.now()}`);
  const storageId = await upload(A, stored, "text/plain");
  const storedAttachment = await A.call<string>("dashboard:registerAttachment", { key: A.KEY, conversationId: chat, messageKey: "sync-stored", storageId, fileName: "stored.txt", contentType: "text/plain", size: stored.length });
  const uploaded = Buffer.from(`owner upload ${Date.now()}`);
  const uploadPath = await ownerUpload(A, uploaded, "upload.txt");
  const uploadAttachment = await A.call<string>("dashboard:registerAttachment", { key: A.KEY, conversationId: chat, messageKey: "sync-upload", localPath: uploadPath, fileName: "upload.txt", contentType: "text/plain", size: uploaded.length });
  mkdirSync(join(A.home, "files"), { recursive: true });
  writeFileSync(join(A.home, "files", "report.txt"), "Desk's report");
  await A.call("library:sync", {});
  await B.call<string>("todos:add", { key: B.KEY, title: "Laptop: before joining" });

  // --- Pairing ----------------------------------------------------------------------------------
  let code = "";
  await step("pairingCodeWorksOnceAndRefusesAWrongOne", async () => {
    code = (await A.call<{ code: string }>("sync:pair", { key: A.KEY })).code;
    // Both are on this one machine: the code's network addresses are this machine's, reached here as 127.0.0.1.
    const payload = JSON.parse(Buffer.from(code.slice("perry-sync-".length), "base64url").toString("utf8"));
    assert.ok(payload.a.length >= 0 && /^[A-Za-z0-9_-]{43}$/.test(payload.s), "the code carries a 256-bit secret");
    payload.a = [A.BASE];
    code = `perry-sync-${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
    const wrong = { ...payload, s: Buffer.alloc(32, 7).toString("base64url") };
    await assert.rejects(B.call("sync:join", { key: B.KEY, code: `perry-sync-${Buffer.from(JSON.stringify(wrong)).toString("base64url")}` }), /not this computer's current one|Could not reach/);
    const joined = await B.call<{ name: string }>("sync:join", { key: B.KEY, code });
    assert.equal(joined.name, "Desk");
    await assert.rejects(B.call("sync:join", { key: B.KEY, code }), /already syncs/);
    return { joined };
  });

  await step("joiningComputerBacksUpThenTakesTheGroupsData", async () => {
    await until("the desk's to-dos on the laptop", () => Boolean(todo(B, "Desk: keep") && todo(B, "Desk: same field")), 60);
    assert.equal(todo(B, "Laptop: before joining"), undefined, "the laptop's own data was replaced, not merged");
    const backups = readdirSync(join(B.home, "sync-backups"));
    assert.equal(backups.length, 1);
    assert.ok(existsSync(join(B.home, "sync-backups", backups[0], "perry.sqlite")), "the laptop's database was copied first");
    assert.ok(existsSync(join(B.home, "sync-backups", backups[0], "credential-key")), "with its credential key");
    assert.ok(B.rows("notes").some((row) => JSON.stringify(row).includes("Desk note that must reach the laptop")));
    // Its runner was connected again with a new token (failure-cases.md, 18); it exits to take it, and
    // perry run starts it again, as this replay does.
    const token = JSON.parse(readFileSync(join(B.home, "runner.json"), "utf8")).token;
    await until("the laptop's new runner row on the desk", () => A.rows("runners").some((row) => row.token === token && row.name === "Laptop"), 30);
    await sleep(6_000);
    B.start("runner");
    await B.until(async () => (await B.computers()).some((c) => c.name === "Laptop" && c.online), "the laptop's runner back", 90);
  });

  await step("credentialsDecryptOnTheJoinedComputer", async () => {
    await until("the secret on the laptop", async () => (await B.call<string | null>("secrets:get", { name: "GEMINI_API_KEY" })) === "desk-secret-value-1234", 30);
    assert.equal(readFileSync(join(A.home, "credential-key"), "utf8"), readFileSync(join(B.home, "credential-key"), "utf8"));
    assert.ok(!existsSync(join(B.home, "credential-key.next")));
  });

  await step("oneRowTablesHaveOneIdEverywhere", async () => {
    const id = singletonId("installation");
    await until("installation on the laptop", () => B.rows("installation").some((row) => row._id === id), 30);
    assert.deepEqual(A.rows("installation").map((row) => row._id), [id]);
    assert.deepEqual(B.rows("installation").map((row) => row._id), [id]);
  });

  await step("filesArriveBeforeTheRowsThatNameThem", async () => {
    await until("attachments on the laptop", () => B.rows("chatAttachments").some((row) => row._id === uploadAttachment) && B.rows("chatAttachments").some((row) => row._id === storedAttachment), 30);
    const laptopUpload = B.rows("chatAttachments").find((row) => row._id === uploadAttachment)!;
    assert.ok(laptopUpload.localPath.startsWith(B.home), "a path in Perry's folder is rewritten to this computer's");
    assert.ok(existsSync(laptopUpload.localPath));
    assert.deepEqual(await media(B, `/api/media/${uploadAttachment}`), uploaded);
    assert.deepEqual(await media(B, `/api/media/${storedAttachment}`), stored);
    await until("the desk's files folder on the laptop", () => existsSync(join(B.home, "files", "report.txt")), 30);
  });

  await step("laptopLibraryNeverDropsTheDesksFiles", async () => {
    // A file of the desk's outside Perry's folders: the laptop must not drop it, nor read its own file at that path.
    const outside = join(outsideDir, "desk-outside.txt");
    writeFileSync(outside, "outside Perry's folders, on the desk");
    const outsideAttachment = await A.call<string>("dashboard:registerAttachment", { key: A.KEY, conversationId: chat, messageKey: "sync-outside", localPath: outside, fileName: "outside.txt", contentType: "text/plain", size: 36 });
    await until("outside attachment on the laptop", () => B.rows("chatAttachments").some((row) => row._id === outsideAttachment), 30);
    const before = B.rows("library").length;
    await B.call("library:sync", {});
    await sleep(1500);
    assert.equal(B.rows("library").length, before, "the laptop's Library sync dropped nothing");
    assert.equal(A.rows("library").length, before);
    // Served on the laptop by asking the desk for it (failure-cases.md, 36).
    assert.deepEqual(await media(B, `/api/media/${outsideAttachment}`), Buffer.from("outside Perry's folders, on the desk"));
    return { library: before };
  });

  await step("changesFlowBothWaysLive", async () => {
    const started = Date.now();
    await B.call("todos:add", { key: B.KEY, title: "Laptop: after joining" });
    await until("laptop to-do on the desk", () => Boolean(todo(A, "Laptop: after joining")), 10);
    const there = Date.now() - started;
    await A.call("todos:setDone", { key: A.KEY, id: deskTodos.keep, done: true });
    await until("done on the laptop", () => Boolean(todo(B, "Desk: keep")?.doneAt), 10);
    return { laptopToDeskMs: there, bothWays: true };
  });

  await step("liveViewsReRunOnTheOtherComputersChanges", async () => {
    // The dashboard's change stream on the desk reports a table the laptop wrote.
    const controller = new AbortController();
    const response = await fetch(`${A.BASE}/api/backend/events`, { signal: controller.signal, headers: { authorization: `Bearer ${A.KEY}` } });
    const reader = response.body!.getReader();
    let seen = "";
    const reading = (async () => { for (;;) { const { value, done } = await reader.read(); if (done) return; seen += Buffer.from(value).toString(); if (seen.includes("\"todos\"")) return; } })();
    await B.call("todos:add", { key: B.KEY, title: "Laptop: live view" });
    await Promise.race([reading, sleep(10_000)]);
    controller.abort();
    assert.ok(seen.includes("\"todos\""), "the desk's dashboard heard of the laptop's to-do");
  });

  // --- Apart, then together again --------------------------------------------------------------
  const deskDevice = device(A)!, laptopDevice = device(B)!;
  await step("editsMadeApartConvergeFieldByField", async () => {
    await B.call("sync:setAddress", { key: B.KEY, device: deskDevice, url: "127.0.0.1:9" });
    await until("laptop sees the desk unreachable", async () => (await status(B)).devices.find((d) => d.device === deskDevice)?.link?.state === "offline", 30);
    await A.call("todos:setRepeat", { key: A.KEY, id: deskTodos.fields, repeat: "0 9 * * 1" });
    await A.call("todos:remove", { key: A.KEY, id: deskTodos.gone });
    await A.call("todos:setRepeat", { key: A.KEY, id: deskTodos.clash, repeat: "0 8 * * *" });
    await A.call("installation:setDefaultAccess", { access: "auto" });
    // Only the laptop connects, so with its address for the desk dead they are apart both ways: the desk's edits stay there.
    await sleep(3_000);
    assert.notEqual(todo(B, "Desk: two fields")?.repeat, "0 9 * * 1", "apart, the desk's edit did not reach the laptop");
    assert.ok(todo(B, "Desk: deleted vs edited"), "apart, the desk's deletion did not reach the laptop");
    await B.call("todos:pushBack", { key: B.KEY, id: deskTodos.fields, minutes: 90 });
    await B.call("todos:setDone", { key: B.KEY, id: deskTodos.gone, done: true });
    await B.call("todos:setRepeat", { key: B.KEY, id: deskTodos.clash, repeat: "0 18 * * *" });
    await B.call("installation:setManners", { dailyLimit: 7, setting: "dailyLimit" });
    await B.call("todos:add", { key: B.KEY, title: "Laptop: made apart" });
    notes.apartAt = Date.now();
  });

  await step("laptopTakesOverMainDutiesWhileTheDeskIsUnreachable", async () => {
    // Both are up but apart: the laptop cannot tell, so it stands in after two minutes (failure-cases.md, 25, 27).
    await until("laptop acting as main", async () => (await status(B)).devices.find((d) => d.here)?.actingMain === true, 170);
    assert.equal((await status(A)).devices.find((d) => d.here)?.actingMain, true, "the desk, apart, still acts as main");
    return { afterMs: Date.now() - (notes.apartAt as number) };
  });

  await step("reconnectedTheyConvergeAndHandBackMain", async () => {
    await B.call("sync:setAddress", { key: B.KEY, device: deskDevice, url: A.BASE });
    await until("the laptop's apart to-do on the desk", () => Boolean(todo(A, "Laptop: made apart")), 60);
    await converged("todos", 30);
    const fields = todo(A, "Desk: two fields")!;
    assert.equal(fields.repeat, "0 9 * * 1", "the desk's field survived");
    assert.ok(fields.dueAt, "the laptop's field survived");
    assert.equal(todo(A, "Desk: deleted vs edited"), undefined, "the deletion won over the later edit");
    assert.equal(todo(B, "Desk: deleted vs edited"), undefined);
    assert.equal(todo(A, "Desk: same field")!.repeat, "0 18 * * *", "the later write won the same field, on both");
    await until("installation converged", () => same(A.rows("installation"), B.rows("installation")), 30);
    const install = A.rows("installation")[0];
    assert.equal(install.defaultAccess, "auto");
    assert.equal(install.dailyLimit, 7, "the laptop's field of the same one-row document survived");
    await until("laptop hands main back", async () => (await status(B)).devices.find((d) => d.here)?.actingMain === false, 30);
    return { installationRows: A.rows("installation").length };
  });

  await step("searchAndVectorsTravelWithTheirDocuments", async () => {
    const rows = B.sql<{ n: number }>(`SELECT count(*) AS n FROM "_search_notes_search_text" WHERE body MATCH 'laptop'`);
    assert.ok((rows[0]?.n ?? 0) > 0, "the desk's note is found by word search on the laptop");
  });

  await step("restartedComputerCatchesUpFromItsCursor", async () => {
    // The desk's server goes off; the laptop keeps working alone, and the desk catches up when it is back.
    A.stop(serverA);
    await until("laptop sees the desk gone", async () => (await status(B)).devices.find((d) => d.device === deskDevice)?.link?.state === "offline", 60);
    await B.call("todos:add", { key: B.KEY, title: "Laptop: while the desk was off" });
    serverA = A.start("server");
    await A.until(() => fetch(`${A.BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "desk server back", 120);
    await until("the desk caught up", () => Boolean(todo(A, "Laptop: while the desk was off")), 90);
    await converged("todos", 30);
  });

  await step("anotherVersionPausesSyncAndNothingIsSkipped", async () => {
    // The laptop's link secret, to speak for it as a laptop on another version would.
    const peer = B.sql<{ secret: string }>("SELECT secret FROM _sync_peers WHERE device = ?", [deskDevice])[0];
    const key = keyFrom(peer.secret, "link");
    const body = seal(key, { device: laptopDevice, name: "Laptop", platform: process.platform, home: B.home, schema: "another-version", protocol: 1, at: Date.now(), since: 0, push: [], pushUpTo: 0, wait: false }, `exchange|${laptopDevice}|${deskDevice}`);
    const response = await fetch(`${A.BASE}/api/sync/exchange`, { method: "POST", headers: { "x-perry-sync-device": laptopDevice, "content-type": "application/octet-stream" }, body: new Uint8Array(body) });
    const reply = open<{ error?: string; rows: unknown[] }>(key, new Uint8Array(await response.arrayBuffer()), `exchange-reply|${deskDevice}|${laptopDevice}`);
    assert.equal(reply.error, "version");
    assert.equal(reply.rows.length, 0, "nothing is sent to another version");
    // A tampered request does not open.
    const tampered = Buffer.from(body); tampered[tampered.length - 1] ^= 1;
    assert.equal((await fetch(`${A.BASE}/api/sync/exchange`, { method: "POST", headers: { "x-perry-sync-device": laptopDevice }, body: new Uint8Array(tampered) })).status, 401);
    // The real laptop goes on syncing.
    await B.call("todos:add", { key: B.KEY, title: "Laptop: after version check" });
    await until("still syncing", () => Boolean(todo(A, "Laptop: after version check")), 20);
  });

  await step("scheduledCallsRunOnceWhereTheyBelong", async () => {
    // A long scheduled call made on the laptop runs on the main computer (the desk), once.
    const job = await B.call<{ id: string }>("jobs:create", { name: "Sync replay job", at: new Date(Date.now() + 86_400_000).toISOString(), prompt: "A job made on the laptop for the replay." });
    const until70 = Date.now() + 65_000;
    await B.call("jobs:wait", { id: job.id, until: until70, why: "replay" });
    const waitingCall = () => A.sql<{ id: string; device: string }>(
      "SELECT id, device FROM _scheduled WHERE name = 'jobs:run' AND json_extract(args, '$.id') = ? AND runAt = ?", [job.id, until70],
    );
    await until("the call on the desk", () => waitingCall().length > 0, 20);
    const [row] = waitingCall();
    assert.equal(row.device, laptopDevice);
    await until("ran and left the queue on both", () => A.sql("SELECT id FROM _scheduled WHERE id = ?", [row.id]).length === 0 && B.sql("SELECT id FROM _scheduled WHERE id = ?", [row.id]).length === 0, 100);
    const meta = A.sql<{ lifeAt: string; clocks: string }>("SELECT lifeAt, clocks FROM _sync_meta WHERE id = ?", [row.id])[0];
    const claimed = B.sql<{ clocks: string }>("SELECT clocks FROM _sync_meta WHERE id = ?", [row.id])[0];
    assert.equal(meta.lifeAt.slice(13), deskDevice, "the desk took it off the queue");
    // Short ones run where they were made: no call of the desk's was ever claimed by the laptop.
    assert.equal(B.sql("SELECT id FROM _scheduled WHERE claimedBy = ? AND device = ?", [laptopDevice, deskDevice]).length, 0);
    return { ranOn: "desk", claimedMeta: Boolean(claimed) };
  });

  await step("deskPetAndLaptopPetAreDifferentPets", async () => {
    await A.call("todos:presence", { key: A.KEY, idleSeconds: 0 }).catch(() => {});
    await B.call("todos:presence", { key: B.KEY, idleSeconds: 0 }).catch(() => {});
    // Through the HTTP API, as the pets call it, so the pet injection applies.
    for (const p of [A, B]) {
      const response = await fetch(`${p.BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "todos:presence", args: { key: p.KEY, idleSeconds: 0 } }) });
      assert.ok(response.ok, await response.text());
    }
    await until("both presences everywhere", () => A.rows("petPresence").filter((row) => row.device).length >= 2 && B.rows("petPresence").filter((row) => row.device).length >= 2, 20);
    const pets = A.rows("petDevices").filter((row) => row.host);
    assert.equal(new Set(pets.map((row) => row.host)).size, 2, "each computer has its own pet device");
  });

  // --- Perry moves a chat to the other computer ------------------------------------------------
  await step("perryMovesAChatToTheOtherComputerAndCarriesOn", async () => {
    const work = await A.call<string>("dashboard:createChat", { key: A.KEY });
    const first = await A.exchange(work, "Hello from the desk", 120);
    assert.ok(first.reply);
    const deskRunner = A.rows("conversations").find((row) => row._id === work)!.codexRunnerId;
    const laptopRunner = A.rows("runners").find((row) => row.name === "Laptop" && !row.revoked)?._id;
    assert.ok(laptopRunner, "the laptop's runner is known on the desk");
    assert.notEqual(deskRunner, laptopRunner);
    await A.call("dashboard:sendChat", { key: A.KEY, id: work, text: `TOOL use_computer ${JSON.stringify({ computer: "laptop", request: "LAPTOP-REQUEST open the notes folder there" })}` });
    await until("the chat moved to the laptop", () => A.rows("conversations").find((row) => row._id === work)?.codexRunnerId === laptopRunner, 120);
    try { await until("a turn ran on the laptop and its reply is on the desk", () => A.turnsOf(work).some((turn) => turn.runnerId === laptopRunner && turn.status === "done"), 180); }
    catch (error) {
      // What each computer had then, so a failure here can be told apart without running it again.
      const turns = (p: Perry) => p.turnsOf(work).map((turn) => ({ id: turn._id, status: turn.status, runnerId: turn.runnerId, error: turn.error }));
      notes.whenTheTurnDidNotRun = {
        deskTurns: turns(A), laptopTurns: turns(B), laptopRunner,
        deskRunners: A.rows("runners").map((row) => ({ id: row._id, name: row.name, revoked: row.revoked, lastSeenAt: row.lastSeenAt })),
        laptopRunners: B.rows("runners").map((row) => ({ id: row._id, name: row.name, revoked: row.revoked, lastSeenAt: row.lastSeenAt })),
        laptopSync: await status(B).catch(String), now: Date.now(),
      };
      throw error;
    }
    const laptopLog = B.fakeLog(join(B.home, "fake-grok"));
    assert.ok(laptopLog.some((entry) => typeof entry.prompt === "string" && entry.prompt.includes("LAPTOP-REQUEST")), "the laptop's engine got the request");
    const deskLog = A.fakeLog(join(A.home, "fake-grok"));
    assert.ok(!deskLog.some((entry) => typeof entry.prompt === "string" && entry.prompt.includes("Do this on Laptop")), "the desk did not do the work");
    await until("the laptop's reply in the desk's chat", async () => (await A.messagesOf(work)).filter((m) => m.role === "assistant").length >= 3, 60);
    return { turns: A.turnsOf(work).map((turn) => ({ status: turn.status, on: turn.runnerId === laptopRunner ? "laptop" : "desk" })) };
  });

  await step("libraryDeletionReachesTheOtherCopy", async () => {
    const item = A.rows("library").find((row) => String(row.localPath ?? "").endsWith("report.txt"));
    assert.ok(item, "the desk's report is in the Library");
    await A.call("library:remove", { key: A.KEY, id: item._id });
    await until("the laptop's copy is gone", () => !existsSync(join(B.home, "files", "report.txt")), 30);
    await B.call("library:sync", {});
    await sleep(1500);
    assert.ok(!B.rows("library").some((row) => String(row.localPath ?? "").endsWith("report.txt")), "the files index did not bring it back");
  });

  await step("removedComputerStopsSyncingAndKeepsItsCopy", async () => {
    await A.call("sync:remove", { key: A.KEY, device: laptopDevice });
    await until("laptop off sync", async () => (await status(B)).enabled === false, 40);
    const notice = await B.call<{ notice: string | null }>("sync:status", { key: B.KEY });
    assert.match(String(notice.notice), /removed/);
    assert.ok(todo(B, "Desk: same field"), "the laptop keeps its copy");
  });

  passed = Object.values(checks).every(Boolean);
} catch (error) {
  checks.harness = false;
  notes.harness = String(error instanceof Error ? error.stack : error);
  console.error(error);
} finally {
  notes.serverLogDesk = A.logs.server.split("\n").filter((line) => line.includes("[perry] sync") || line.includes("main") || /error/i.test(line)).slice(-40);
  notes.serverLogLaptop = B.logs.server.split("\n").filter((line) => line.includes("[perry] sync") || line.includes("main") || /error/i.test(line)).slice(-40);
  writeFileSync(join(outDir, "checks.json"), `${JSON.stringify({ checks, notes, passed }, null, 2)}\n`);
  rmSync(outsideDir, { recursive: true, force: true });
  await A.finish({ role: "desk" });
  await B.finish({ role: "laptop" });
  console.log(JSON.stringify({ passed, failed: Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name) }, null, 2));
  process.exit(passed ? 0 : 1);
}
