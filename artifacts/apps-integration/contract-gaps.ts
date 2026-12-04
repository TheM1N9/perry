/**
 * The apps contract's gaps from coverage.md, end to end against one throwaway Perry (the production build, a
 * temporary PERRY_HOME, the real runner driving the fake Grok agent). No phone, no desktop app and no model: the
 * phone's calls are made as the app makes them, with the device key it pairs for.
 *   bun artifacts/apps-integration/contract-gaps.ts <outDir>
 *
 * Stand-ins: `tailscale` on PATH (a tailnet with HTTPS certificates, whose `serve` config lives in a file), and
 * Expo's push service (PERRY_EXPO_PUSH_URL), which takes every message and, once told to, reports every phone as
 * gone when asked for receipts.
 *
 * What could go wrong, each a check below:
 * - A code made for a phone pairs a computer, or is used up by the wrong app so the phone can't use it
 *   (pairingCodeIsForTheKindItWasMadeFor, C2).
 * - The event stream answers without a key, or refuses the owner's or a device's (eventsNeedAKey, C6).
 * - A slow reply nobody looked at, or a due to-do, never reaches the phone, or says what it is about with
 *   previews off (replyAndTodoPushed, C11).
 * - A token Expo's receipts say is gone keeps being pushed to (goneTokenDeletedFromReceipts, C10, E42).
 * - `perry remote` does not set up `tailscale serve`, print the https address, or put it on the pairing QR first;
 *   `perry status` does not show it; `perry remote off` leaves it (perryRemoteOnAndOff, C12).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO } from "../engine-acp/harness";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "contract-gaps"));
mkdirSync(OUT, { recursive: true });
if (process.platform === "win32") throw new Error("The tailscale stand-in is a shell script: run this check on Linux or macOS.");
if (existsSync(join(REPO, ".env.local"))) throw new Error("This checkout has a .env.local, which `perry remote` would read. Run the check in one without.");

// --- Stand-ins -------------------------------------------------------------------------------------------------

const world = mkdtempSync(join(tmpdir(), "perry-contract-gaps-"));
const bin = join(world, "bin");
const serveFile = join(world, "serve.json");
const TAILNET_HOST = "perry-box.tail0000.ts.net";
const TAILNET_URL = `https://${TAILNET_HOST}`;
/** Whether an address is the tailnet one, by its host. */
const onTailnet = (url: string) => new URL(url).hostname === TAILNET_HOST;
/** The lines of some output, trimmed. */
const lines = (text: string) => text.split("\n").map((line) => line.trim());
mkdirSync(bin);
writeFileSync(serveFile, "{}");
// Answers what Perry asks of Tailscale: status, serve status, serve on and off. Anything else fails.
writeFileSync(join(bin, "tailscale"), `#!/bin/sh
case "$*" in
  "status --json") printf '%s' '{"BackendState":"Running","Self":{"DNSName":"${TAILNET_HOST}."},"CertDomains":["${TAILNET_HOST}"]}' ;;
  "serve status --json") cat "${serveFile}" ;;
  "serve --bg --https=443 "*) printf '{"TCP":{"443":{"HTTPS":true}},"Web":{"${TAILNET_HOST}:443":{"Handlers":{"/":{"Proxy":"%s"}}}}}' "$4" > "${serveFile}" ;;
  "serve --https=443 off") printf '{}' > "${serveFile}" ;;
  *) echo "the stand-in tailscale does not do: $*" >&2; exit 1 ;;
esac
`);
chmodSync(join(bin, "tailscale"), 0o755);
const PATH = `${bin}:${process.env.PATH}`;

type Pushed = { to: string; title: string; body: string; data: Record<string, string> };
const pushed: Pushed[] = [];
const receiptsAsked: string[] = [];
let tickets = 0;
/** Until set, receipts are not ready yet; then every phone is gone. */
let phonesGone = false;
const expo = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const body = JSON.parse(Buffer.concat(chunks).toString() || "null");
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url?.endsWith("/send")) {
      pushed.push(...body as Pushed[]);
      res.end(JSON.stringify({ data: (body as Pushed[]).map(() => ({ status: "ok", id: `ticket-${++tickets}` })) }));
    } else {
      const ids = (body as { ids: string[] }).ids;
      receiptsAsked.push(...ids);
      res.end(JSON.stringify({ data: phonesGone ? Object.fromEntries(ids.map((id) => [id, { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } }])) : {} }));
    }
  });
});
await new Promise<void>((done) => expo.listen(0, "127.0.0.1", done));

const app = await perry({
  name: "contract-gaps", outDir: OUT, engine: "grok",
  runnerEnv: (home) => {
    const dir = join(home, "fake-grok");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "grok-signed-in"), "yes");
    return { PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, FAKE_ACP_HOME: dir, CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") };
  },
  env: {
    PATH, PERRY_EXPO_PUSH_URL: `http://127.0.0.1:${(expo.address() as { port: number }).port}`, PERRY_EXPO_RECEIPT_MS: "2000",
    PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts/connector-details/preload.mjs")).href}`,
  },
});
const { KEY, BASE, until, call } = app;

/** A call as an app makes it, with no key or its own (`POST /api/backend/call`). */
async function asApp<T>(path: string, args: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${BASE}/api/backend/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path, args }) });
  const body = await response.json() as { value?: T; error?: string };
  if (!response.ok || body.error) throw new Error(`${path}: ${response.status} ${body.error ?? ""}`);
  return body.value as T;
}
type Redeemed = { key?: string; device?: string; error?: string; reason?: string };
const redeem = (code: string, kind: "phone" | "desktop", installId: string) => asApp<Redeemed>("devices:redeem", { code, name: `e2e ${kind}`, kind, platform: "e2e", appVersion: "0.0.0", installId });
/** The perry CLI against this Perry, as `perry <args>` would run. */
const perryCli = (...args: string[]) => {
  const ran = spawnSync(process.execPath, [join(REPO, "scripts", "perry.ts"), ...args], {
    cwd: REPO, encoding: "utf8", timeout: 120_000,
    env: { ...process.env, PATH, PERRY_HOME: app.home, PERRY_PORT: new URL(BASE).port, DASHBOARD_KEY: KEY, NO_COLOR: "1" },
  });
  return { code: ran.status, text: `${ran.stdout}${ran.stderr}`.replace(/\x1b\[[0-9;]*m/g, "") };
};

const step = async (name: string, run: () => Promise<unknown>) => {
  try { app.check(name, true, await run()); }
  catch (error) { app.check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500)); }
};

let phoneKey = "";
let phoneToken = "";
try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "production server", 120);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "runner online with Grok", 120);

  await step("pairingCodeIsForTheKindItWasMadeFor", async () => {
    const forPhone = await call<{ code: string }>("devices:pairStart", { key: KEY, kind: "phone" });
    const wrong = await redeem(forPhone.code, "desktop", "contract-desktop");
    assert.equal(wrong.reason, "kind");
    assert.match(wrong.error ?? "", /for a phone/);
    // Kept for the phone, not used up.
    const phone = await redeem(forPhone.code, "phone", "contract-phone");
    assert.ok(phone.key?.startsWith("dev_"), JSON.stringify(phone));
    phoneKey = phone.key!;
    // Made without a kind, as Settings → Devices makes it: either app may use it.
    const either = await call<{ code: string }>("devices:pairStart", { key: KEY });
    const desktop = await redeem(either.code, "desktop", "contract-desktop");
    assert.ok(desktop.key?.startsWith("dev_"), JSON.stringify(desktop));
    const kinds = (await call<{ devices: Array<{ kind: string }> }>("devices:list", { key: KEY })).devices.map((d) => d.kind).sort();
    assert.deepEqual(kinds, ["desktop", "phone"]);
    return { wrongKind: wrong.error };
  });

  await step("eventsNeedAKey", async () => {
    const status = async (headers: Record<string, string>) => {
      const controller = new AbortController();
      const response = await fetch(`${BASE}/api/backend/events`, { headers: { accept: "text/event-stream", ...headers }, signal: controller.signal });
      controller.abort();
      return response.status;
    };
    const seen = { none: await status({}), wrong: await status({ authorization: "Bearer not-a-key" }), owner: await status({ authorization: `Bearer ${KEY}` }), phone: await status({ authorization: `Bearer ${phoneKey}` }) };
    assert.deepEqual(seen, { none: 401, wrong: 401, owner: 200, phone: 200 });
    return seen;
  });

  await step("replyAndTodoPushed", async () => {
    phoneToken = "ExponentPushToken[contract-gaps-phone]";
    await asApp("push:register", { key: phoneKey, token: phoneToken, platform: "ios" });
    // Previews off: what is pushed names the kind of thing only.
    await asApp("push:setPrefs", { key: phoneKey, notify: { previews: false } });
    const chat = await call<string>("dashboard:createChat", { key: KEY });
    await call("dashboard:sendChat", { key: KEY, id: chat, text: "QUIET 22" });
    await until(() => pushed.some((m) => m.data.kind === "reply" && m.data.chatId === chat), "a push for the slow reply nobody saw", 120);
    const todo = await call<string>("todos:add", { key: KEY, title: "Water the plants with the secret code 4417", dueAt: Date.now() + 3_000 });
    await until(() => pushed.some((m) => m.data.kind === "todo" && m.data.todoId === todo), "a push for the due to-do", 90);
    const reply = pushed.find((m) => m.data.kind === "reply")!;
    const due = pushed.find((m) => m.data.kind === "todo")!;
    assert.equal(reply.to, phoneToken);
    assert.ok(!due.body.includes("4417") && !due.title.includes("4417"), "a to-do's words with previews off");
    return { reply: { title: reply.title, body: reply.body }, todo: { title: due.title, body: due.body } };
  });

  await step("goneTokenDeletedFromReceipts", async () => {
    // From now on every receipt says the phone is gone, so the token goes once the next receipt is read: one still
    // asked for from the pushes above, or the next push's.
    assert.ok(app.rows("pushTokens").some((row) => row.token === phoneToken), "the token went before Expo said so");
    phonesGone = true;
    const asked = receiptsAsked.length;
    await call<string>("todos:add", { key: KEY, title: "Maybe the last one this phone gets", dueAt: Date.now() + 1_000 });
    await until(() => receiptsAsked.length > asked, "Perry asking Expo for a receipt", 120);
    await until(() => !app.rows("pushTokens").some((row) => row.token === phoneToken), "the token deleted", 60);
    const before = pushed.length;
    const todo = await call<string>("todos:add", { key: KEY, title: "After the token went", dueAt: Date.now() + 1_000 });
    await new Promise((done) => setTimeout(done, 8_000));
    assert.ok(!pushed.slice(before).some((m) => m.data.todoId === todo), "pushed to a token Expo said was gone");
    return { receiptsAsked: receiptsAsked.length };
  });

  await step("perryRemoteOnAndOff", async () => {
    const qrBefore = (await call<{ qr: string | null; urls: Array<{ url: string }> }>("devices:pairStart", { key: KEY })).urls.map((u) => u.url);
    assert.ok(!qrBefore.some(onTailnet));
    const on = perryCli("remote");
    assert.equal(on.code, 0, on.text);
    assert.ok(lines(on.text).includes(`Perry is at ${TAILNET_URL}`), on.text);
    const status = perryCli("status");
    assert.ok(lines(status.text).some((line) => line.split(/\s+/)[0] === "remote" && line.split(/\s+/)[1] === TAILNET_URL), status.text);
    const paired = await call<{ qr: string; urls: Array<{ url: string; via: string }> }>("devices:pairStart", { key: KEY });
    assert.deepEqual(paired.urls[0], { url: TAILNET_URL, via: "tailscale-https" });
    assert.ok(new URL(paired.qr).searchParams.getAll("u")[0] === TAILNET_URL, paired.qr);
    const again = perryCli("remote");
    assert.match(again.text, /already at/);
    const off = perryCli("remote", "off");
    assert.equal(off.code, 0, off.text);
    assert.match(off.text, /no longer reaches Perry/);
    const after = (await call<{ urls: Array<{ url: string }> }>("devices:pairStart", { key: KEY })).urls.map((u) => u.url);
    assert.ok(!after.some(onTailnet), "the address still on the QR");
    assert.ok(!existsSync(join(app.home, "remote.json")));
    return { on: on.text.trim().split("\n").slice(0, 3), status: status.text.split("\n").find((line) => line.includes("remote"))?.trim() };
  });

  await step("theKeysAreInNoLog", async () => {
    assert.ok(![app.logs.server, app.logs.runner].some((text) => text.includes(KEY) || (phoneKey && text.includes(phoneKey))));
  });
} catch (error) {
  app.notes.stoppedAt = String(error instanceof Error ? error.stack ?? error.message : error);
  app.check("ranToTheEnd", false);
} finally {
  app.notes.pushed = pushed.map((m) => ({ kind: m.data.kind, title: m.title, body: m.body }));
  expo.close();
  const passed = await app.finish({ platform: process.platform });
  rmSync(world, { recursive: true, force: true });
  process.exit(passed ? 0 : 1);
}
