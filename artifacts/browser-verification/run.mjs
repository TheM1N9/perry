// Native Runtime -> authenticated MCP -> owned Chrome -> owner controls -> same turn.
// Failure inventory is recorded in failure-cases.md before this replay.
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";

if (!process.argv[2]) throw Error("Pass a disposable output directory");
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "perry-browser-verification-"));
const baselineRevision = process.argv.find(arg => arg.startsWith("--baseline="))?.slice("--baseline=".length);
const baseline = process.argv.includes("--baseline") || Boolean(baselineRevision);
const baselineCommit = baselineRevision ?? "e89a386f70b697fd09b34f76ad3309dd861c7d63";
if (!/^[a-f0-9]{40}$/.test(baselineCommit)) throw Error("The baseline must be a full commit SHA");
if (baseline) {
  const originals = new Map();
  for (const path of ["convex/lib/browser.ts", "server/browser-host.ts", "lib/browser-protocol.ts", "convex/tools.ts"]) {
    const result = spawnSync("git", ["show", `${baselineCommit}:${path}`], { encoding: "utf8", windowsHide: true });
    if (result.status !== 0) throw Error(result.stderr);
    originals.set(new URL(`../../${path}`, import.meta.url).href, result.stdout);
  }
  registerHooks({ load(url, context, nextLoad) { const loaded = nextLoad(url, context); return originals.has(url) ? { ...loaded, source: originals.get(url) } : loaded; } });
}
process.env.PERRY_HOME = home;
process.env.DASHBOARD_KEY = "synthetic-browser-verification-key";
process.env.PERRY_CREDENTIAL_KEY = "96".repeat(32);
process.env.PERRY_BROWSER_PATH ??= process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome";
delete process.env.PERRY_BROWSER_HEADED;
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.COMPOSIO_API_KEY;
const key = process.env.DASHBOARD_KEY, token = "synthetic-browser-verification-runner";
const report = { baseline, baselineCommit: baseline ? baselineCommit : undefined, checks: {}, realAccountsUsed: 0, realChallengesCompleted: 0, modelTurnsStarted: 0, homeRemoved: false };
const save = () => writeFileSync(join(out, "result.json"), JSON.stringify(report, null, 2) + "\n");
save();
const check = (name, passed) => { report.checks[name] = Boolean(passed); save(); console.log(JSON.stringify({ name, passed: Boolean(passed) })); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (predicate, timeout = 15000) => { const end = Date.now() + timeout; while (!await predicate()) { if (Date.now() >= end) throw Error("Native browser fixture timed out"); await sleep(50); } };
const nativeFetch = globalThis.fetch, nativeTimeout = globalThis.setTimeout, nativeClearTimeout = globalThis.clearTimeout;
const idleCallbacks = new Map();
let frameRequests = 0;
globalThis.setTimeout = (callback, ms, ...args) => { const timer = nativeTimeout(callback, ms, ...args); if (ms === 600000) idleCallbacks.set(timer, () => callback(...args)); return timer; };
globalThis.clearTimeout = timer => { idleCallbacks.delete(timer); nativeClearTimeout(timer); };
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) throw Error("External Node network is disabled in browser verification replay");
  return nativeFetch(input, options);
};
const service = createServer((request, response) => {
  const path = new URL(request.url, "http://fixture.local").pathname;
  if (request.url.includes("frame=Cross")) frameRequests++;
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.setHeader("content-security-policy", "default-src 'self' 'unsafe-inline'; frame-src 'self'; connect-src 'self'");
  if (path === "/readiness-stream") { response.setHeader("content-type", "text/event-stream"); response.write("data: connected\n\n"); return; }
  if (path === "/readiness-stream-page") return response.end(`<!doctype html><h1>Before stream</h1><button onclick="fetch('/readiness-stream').then(()=>document.querySelector('h1').textContent='Stream connected')">Connect stream</button>`);
  if (path === "/readiness-slow-image") {
    response.setHeader("content-type", "image/gif"); response.setHeader("cache-control", "no-store");
    const timer = setTimeout(() => response.end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")), 2400);
    response.once("close", () => clearTimeout(timer)); return;
  }
  if (path === "/readiness-fast-frame") return response.end("<!doctype html><title>Fast readiness frame</title><p>Fast frame ready</p>");
  if (path === "/readiness-poll-response") return response.end("poll");
  if (path === "/readiness-poll-frame") return response.end("<!doctype html><p>Unrelated polling frame</p><script>addEventListener('message',()=>{window.polling??=setInterval(()=>fetch('/readiness-poll-response'),250)})</script>");
  if (path === "/readiness-action-frame") return response.end("<!doctype html><h1>Child before work</h1><button onclick=\"fetch('/readiness-data').then(()=>document.querySelector('h1').textContent='Relevant child ready')\">Relevant child work</button>");
  if (path === "/readiness-polling") {
    response.setHeader("content-security-policy", "default-src 'self' 'unsafe-inline'; frame-src http://127.0.0.1:* http://localhost:*; connect-src 'self'");
    return response.end(`<!doctype html><h1>Before action</h1><button onclick="document.querySelector('h1').textContent='Main action ready';document.getElementById('poll').contentWindow.postMessage('poll','*')">Main immediate work</button><iframe id=poll title="Sibling polling" style="width:300px;height:160px" src="/readiness-poll-frame"></iframe><iframe title="Relevant child" style="width:600px;height:200px" src="http://localhost:${service.address().port}/readiness-action-frame"></iframe>`);
  }
  if (path === "/readiness-main-image") return response.end(`<!doctype html><title>Main load fixture</title><h1>Main image pending</h1><iframe src="/readiness-fast-frame" onload="window.fastFrameLoaded=true"></iframe><img width=64 height=64 src="/readiness-slow-image" onload="window.frameFinishedBeforeImage=window.fastFrameLoaded===true;document.querySelector('h1').textContent='Main image ready'">`);
  if (path === "/readiness-debounce") return response.end(`<!doctype html><title>Debounced search fixture</title><h1>Before debounced search</h1><label>Debounced search<input aria-label="Debounced search" oninput="clearTimeout(window.searchTimer);window.searchTimer=setTimeout(async()=>{const r=await fetch('/readiness-data');document.querySelector('h1').textContent=await r.text()},650)"></label>`);
  if (path.startsWith("/frames")) {
    response.setHeader("content-security-policy", "default-src 'self' 'unsafe-inline'; frame-src http://127.0.0.1:* http://localhost:*; connect-src 'self'");
    const query = new URL(request.url, "http://fixture.local").searchParams;
    const name = ["Same", "Cross", "Nested", "Login", "Challenge"].includes(query.get("name")) ? query.get("name") : "Same";
    if (path === "/frames-review-opacity") return response.end('<!doctype html><h1>Visible ancestor fixture</h1><div style="opacity:0"><iframe src="/frames-review-inner"></iframe></div>');
    if (path === "/frames-review-inner") return response.end('<!doctype html><h1>Invisible frame text</h1><button>Invisible frame button</button>');
    if (path === "/frames-review-loaded") return response.end('<!doctype html><h1>Unpaused embedded document</h1><script>parent.postMessage("review-loaded","*")</script>');
    if (path === "/frames-review-host") return response.end('<!doctype html><h1>Abort host ready</h1>');
    if (path === "/frames-review-choice") return response.end(`<!doctype html><h1>Choice host</h1><iframe id=choice style="width:650px;height:350px" src="http://${query.has("local") ? "127.0.0.1" : "localhost"}:${service.address().port}/frames-review-select"></iframe>`);
    if (path === "/frames-review-select") return response.end(`<!doctype html><h1>Choice before navigation</h1><select aria-label="Review choice" onchange="location.href='http://127.0.0.1:${service.address().port}/frames-review-arrived'"><option>First</option><option>Second</option></select><script>addEventListener('message',e=>{if(e.data==='hide-choice'){document.querySelector('select').style.opacity='0';parent.postMessage('choice-hidden','*')}})</script>`);
    if (path === "/frames-review-arrived") return response.end('<!doctype html><h1>Review renderer replacement</h1>');
    if (path === "/frames-arrived") return response.end(`<!doctype html><title>Arrived frame</title><h1>Frame navigation arrived</h1><a href="http://localhost:${service.address().port}/frames-child?name=Cross">Return cross frame</a>`);
    if (path === "/frames-image-slow") { response.setHeader("content-type", "image/gif"); const timer = setTimeout(() => response.end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")), 1600); response.once("close", () => clearTimeout(timer)); return; }
    if (path === "/frames-image-document") return response.end('<!doctype html><title>Iframe image load</title><h1>Embedded image pending</h1><iframe title="Fast child" src="/readiness-fast-frame"></iframe><img src="/frames-image-slow" onload="document.querySelector(\'h1\').textContent=\'Embedded image ready\'">');
    if (path === "/frames-async-child") return response.end("<!doctype html><title>Async embedded page</title><h1>Embedded loading placeholder</h1><script>fetch('/readiness-data').then(r=>r.text()).then(()=>document.querySelector('h1').textContent='Initial embedded request ready')</script>");
    if (path === "/frames-initial") return response.end(`<!doctype html><title>Initial embedded request</title><h1>Top page ready</h1><iframe title="Initial async frame" style="width:650px;height:360px" src="http://localhost:${service.address().port}/frames-async-child"></iframe>`);
    if (path === "/frames-cap-delayed") { const timer = setTimeout(() => response.end('<!doctype html><title>Late frame</title><h1>Late frame ready</h1><button>Late frame button</button>'), 800); response.once("close", () => clearTimeout(timer)); return; }
    if (path === "/frames-cap") return response.end(`<!doctype html><title>Frame capacity</title><h1>Capacity page ready</h1><script>window.loadedFrames=0</script>${Array.from({ length: 35 }, (_, index) => `<iframe style="width:220px;height:140px" onload="window.loadedFrames++" src="http://localhost:${service.address().port}/${index === 0 ? "frames-cap-delayed?fixture=capacity" : "frames-child?name=Login"}&index=${index}"></iframe>`).join("")}`);
    if (path === "/frames-long-url") return response.end(`<!doctype html><title>Long frame URL</title><h1>Long URL fixture</h1><iframe title="Long address" style="width:700px;height:500px" src="http://localhost:${service.address().port}/frames-child?name=Cross&synthetic=${"x".repeat(6000)}"></iframe>`);
    if (path === "/frames-child") return response.end(`<!doctype html><title>${name} frame</title><h1>${name} frame content</h1><form onsubmit="event.preventDefault();document.querySelector('h1').textContent='${name} submitted'"><label>${name} input<input name=q aria-label="${name} input" oninput="document.querySelector('h1').textContent='${name} typed '+this.value"></label><label>${name} choice<select aria-label="${name} choice" onchange="document.querySelector('h1').textContent='${name} selected '+this.value"><option>First</option><option>Second</option></select></label><label>${name} password<input type=password value="synthetic-frame-password-guard" aria-label="${name} password" oninput="document.querySelector('h1').textContent='${name} password changed';this.form.querySelector('output').textContent=this.value"></label><button type=button onclick="${name === "Cross" ? "fetch('/readiness-data?frame=Cross').then(()=>document.querySelector('h1').textContent='Cross clicked')" : "document.querySelector('h1').textContent='"+name+" clicked'"}">${name} button</button><button>${name} submit</button><output></output></form>${name === "Challenge" ? '<div class=cf-turnstile>Verify you are human</div><input type=hidden name=cf-turnstile-response>' : ''}${name === "Cross" ? `<a href="http://127.0.0.1:${service.address().port}/frames-arrived">Cross navigate link</a><a href="http://localhost:${service.address().port}/frames-image-document">Cross image link</a><form action="http://127.0.0.1:${service.address().port}/frames-arrived"><label>Cross navigate search<input name=q aria-label="Cross navigate search"></label></form>` : ""}${name === "Same" ? '<a href="/frames-image-document">Same image link</a><iframe title="Nested frame" style="width:550px;height:300px;border:7px solid;transform:scale(.8);transform-origin:0 0" src="/frames-child?name=Nested"></iframe>' : ''}`);
    if (path === "/frames") return response.end(`<!doctype html><title>Frame fixture</title><h1>Frame fixture</h1><label>Parent username<input aria-label="Parent username"></label><div id=shadow></div><iframe id=same title="Same frame" style="width:650px;height:680px;border:9px solid;transform:scale(.85);transform-origin:0 0" src="/frames-child?name=Same"></iframe><iframe id=cross title="Cross frame" style="width:650px;height:360px;border:9px solid;transform:scale(.8);transform-origin:0 0" src="http://localhost:${service.address().port}/frames-child?name=Cross"></iframe><script>const root=document.getElementById('shadow').attachShadow({mode:'open'});const button=document.createElement('button');button.textContent='Shadow button';button.onclick=()=>button.textContent='Shadow clicked';root.append(button);</script>`);
    if (path === "/frames-challenge") return response.end(`<!doctype html><title>Embedded challenge</title><iframe title="Challenge frame" style="width:650px;height:360px" src="http://localhost:${service.address().port}/frames-child?name=Challenge"></iframe>`);
    if (path === "/frames-hidden") return response.end('<!doctype html><title>Hidden frame</title><h1>Only visible content</h1><iframe style="display:none" src="/frames-child?name=Challenge"></iframe>');
    if (path === "/frames-parent-challenge") return response.end('<!doctype html><title>Nested check</title><iframe title="Parent check" style="width:700px;height:500px" src="/frames-check-parent"></iframe>');
    if (path === "/frames-unrelated") return response.end(`<!doctype html><title>Unrelated child removal</title><iframe title="Cross parent" style="width:700px;height:500px" src="http://localhost:${service.address().port}/frames-unrelated-child"></iframe>`);
    if (path === "/frames-unrelated-child") return response.end("<!doctype html><title>Cross parent</title><h1>Before unrelated removal</h1><button onclick=\"fetch('/readiness-data').then(()=>document.querySelector('h1').textContent='Unrelated removal complete');setTimeout(()=>document.querySelector('iframe').remove(),100)\">Remove unrelated frame</button><iframe title=\"Local nested frame\" src=\"/frames-child?name=Nested\"></iframe>");
    if (path === "/frames-check-parent") return response.end(`<!doctype html><title>Parent check</title><div class=cf-turnstile>Verify you are human</div><input type=hidden name=cf-turnstile-response><iframe title="Nested login" style="width:650px;height:360px" src="http://localhost:${service.address().port}/frames-child?name=Login"></iframe>`);
    if (path === "/frames-shadow-challenge") {
      const markup = '<form onsubmit="event.preventDefault();this.querySelector(\'p\').textContent=\'Shadow submitted\'"><p>Shadow form ready</p><div class=cf-turnstile>Verify you are human</div><input type=hidden name=cf-turnstile-response><button>Shadow guarded submit</button></form>';
      return response.end(`<!doctype html><title>Shadow check</title><h1>Shadow fixture</h1><div id=host></div><script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML=${JSON.stringify(markup)}</script>`);
    }
  }
  if (path === "/readiness-data" || path === "/readiness-fail") {
    const timer = setTimeout(() => { response.statusCode = path.endsWith("fail") ? 500 : 200; response.end("Asynchronous page ready"); }, 2400);
    response.once("close", () => clearTimeout(timer)); return;
  }
  if (path === "/readiness") return response.end(`<!doctype html><title>Readiness fixture</title><h1>Ready for an action</h1><button onclick="load(false)">Load result</button><button onclick="load(true)">Load failure</button><button onclick="setTimeout(()=>load(false),650)">Debounced result</button><button onclick="document.querySelector('h1').textContent='Immediate result'">Immediate action</button><script>async function load(fail){document.querySelector('h1').textContent='Loading placeholder';const r=await fetch(fail?'/readiness-fail':'/readiness-data');document.querySelector('h1').textContent=r.ok?await r.text():'Visible request failure';}</script>`);
  if (path === "/readiness-open") return response.end(`<!doctype html><title>Opening fixture</title><h1>Loading placeholder</h1><script>fetch('/readiness-data').then(r=>r.text()).then(t=>document.querySelector('h1').textContent=t)</script>`);
  if (path === "/article") return response.end("<title>Cloudflare documentation article</title><h1>Understanding browser checks</h1><p>This article discusses Cloudflare, CAPTCHA and verify you are human messages. It is ordinary content, not a challenge.</p>");
  const hidden = path === "/hidden";
  const solved = path === "/solved" || path === "/failed-token";
  const failed = path === "/failed" || path === "/failed-token";
  const automatic = path === "/auto";
  const frame = path === "/iframe";
  const deferred = path === "/deferred";
  const checking = path === "/checking" || automatic || deferred;
  response.end(`<!doctype html><html><title>Verification fixture</title><body>
    <h1>Local sign-in fixture</h1><form onsubmit="event.preventDefault();window.submits=(window.submits||0)+1;${deferred ? 'finish()' : ''}">
    <label>Phone number <input id="phone" type="tel" aria-label="Phone number"></label>
    <label>Password <input id="password" type="password" autocomplete="current-password" value="synthetic-private-password-791a"></label>
    ${frame ? '<iframe title="Synthetic blocked frame" src="https://challenges.cloudflare.com/fixture" style="width:300px;height:150px"></iframe>' : `<div class="cf-turnstile" ${hidden ? 'style="display:none"' : ''}><span id="prompt">${checking ? "Checking your browser" : "Verify you are human"}</span></div>`}
    <input type="hidden" name="cf-turnstile-response" value="${solved ? "synthetic-private-verification-token-483d" : ""}">
    ${failed ? '<p id="failure">We couldn’t finish checking your browser. Retry the check to request a code.</p><button type="button" id="retry" onclick="window.retries=(window.retries||0)+1">Retry browser check</button>' : ''}
    <button type="button" id="complete" onclick="finish()">Complete synthetic verification</button>
    <button id="submit" type="submit">Send code</button></form>
    <script>window.submits=0;function finish(){document.querySelector('[name=cf-turnstile-response]').value='synthetic-private-verification-token-483d';document.querySelector('.cf-turnstile').remove();document.querySelector('#failure')?.remove();document.querySelector('#retry')?.remove();document.querySelector('h1').textContent='Synthetic verification complete';}${automatic ? 'setTimeout(finish,4000)' : ''}</script>
  </body></html>`);
});
let rt, sql, browser, controlBrowser;
const scopes = new Set(), children = new Map(), sessions = new Map();
try {
  await new Promise((resolve, reject) => service.once("error", reject).listen(0, "127.0.0.1", resolve));
  const site = `http://127.0.0.1:${service.address().port}`;
  const [{ Runtime }, { default: schema }, { modules }, { default: http }, web, host, runtime] = await Promise.all([
    import("../../server/runtime.ts"), import("../../convex/schema.ts"), import("../../server/modules.ts"), import("../../convex/http.ts"),
    import("../../convex/lib/browser.ts"), import("../../server/browser-host.ts"), import("../../server/browser-runtime.ts"),
  ]);
  browser = web; controlBrowser = host.controlBrowser;
  sql = new DatabaseSync(join(home, "perry.sqlite"));
  rt = new Runtime(sql, schema, modules, { storageDir: join(home, "storage"), http });
  await rt.stop();
  const call = async (path, args = {}) => (await rt.call(path, args, { internal: true })).value;
  rt.store.insert("installation", { defaultEngine: "codex", onboarding: "skipped", claimedAt: Date.now(), createdAt: Date.now() });
  rt.store.insert("runners", { name: "Synthetic browser runner", token, createdAt: Date.now(), lastSeenAt: Date.now(), engines: [{ kind: "codex", installed: true, signedIn: true, auth: {}, models: [], updatedAt: Date.now() }] });
  const identity = chat => browser.identity(chat);
  const owner = (chat, request) => controlBrowser(chat, request, true);
  const evaluate = async (chat, expression) => (await browser.withBrowserView(chat, () => browser.hostCommand("Runtime.evaluate", { expression, returnByValue: true }))).result.value;
  const fresh = async label => {
    for (const runner of rt.store.all("runners")) rt.store.patch(runner._id, { lastSeenAt: Date.now() });
    const chat = await call("dashboard:createChat", { key }); scopes.add(chat);
    rt.store.patch(chat, { access: "full" });
    const runId = await call("runs:start", { conversationId: chat, prompt: label });
    const turn = await call("codex:enqueueTurn", { conversationId: chat, runId, engine: "codex", prompt: label, instructions: "Synthetic browser fixture only", policy: "queue" });
    const claimed = await call("codex:claimTurn", { token, id: turn });
    if (!claimed?.mcpGrant) throw Error("Synthetic browser turn was not claimable");
    await call("codex:setResume", { token, id: turn, cursor: `synthetic-${label}` });
    sessions.set(chat, { turn, grant: claimed.mcpGrant });
    return chat;
  };
  const mcp = async (chat, args, signal) => {
    const started = Date.now();
    const session = sessions.get(chat);
    const response = await rt.runHttp("/mcp", new Request("http://fixture.local/mcp", { method: "POST", signal, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-perry-chat": chat, "x-perry-turn": session.turn, "x-perry-grant": session.grant }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "browser", arguments: args } }) }));
    const rpc = await response.json(), text = rpc.result?.content?.find(part => part.type === "text")?.text;
    if (!text) throw Error("Native browser MCP did not return a text result");
    const parsed = rpc.result.isError ? { error: text } : JSON.parse(text);
    report.actions ??= [];
    if (report.actions.length < 500) report.actions.push({ action: args.action, path: args.url ? new URL(args.url).pathname : undefined, elapsedMs: Date.now() - started, failed: Boolean(parsed.error) });
    save();
    return parsed.untrusted ? parsed.result : parsed;
  };
  const rememberChild = chat => { const child = browser.browserControl(chat).current?.child; if (child) children.set(chat, child); };
  const close = async chat => {
    const child = children.get(chat) ?? browser.browserControl(chat).current?.child;
    await browser.withBrowserView(chat, async () => browser.closeBrowser());
    if (child) await until(() => child.exitCode !== null || child.signalCode !== null);
    await until(() => !globalThis.__perryBrowserClosingProfiles?.size);
  };
  const open = async (chat, path) => {
    const result = await mcp(chat, { action: "open", ...(identity(chat) ? { identity: identity(chat) } : {}), url: site + path });
    rememberChild(chat); if (result.error) throw Error(result.error); return result;
  };
  // Windowless Chrome reports the user agent it has with a window, so its launch flags tell the two apart.
  const windowless = chat => browser.browserControl(chat).current.child.spawnargs.some(arg => arg.startsWith("--headless"));
  const mode = async (name, value, expected) => {
    if (value === undefined) delete process.env.PERRY_BROWSER_HEADED; else process.env.PERRY_BROWSER_HEADED = value;
    const chat = await fresh(name); const observed = await open(chat, "/article");
    const version = await browser.withBrowserView(chat, () => browser.hostCommand("Browser.getVersion"));
    const status = await owner(chat, { action: "status" });
    check(name, status.nativeWindow === expected && windowless(chat) !== expected && !/HeadlessChrome/.test(version.userAgent) && (baseline || observed.source === "perry"));
    return chat;
  };
  const desktop = runtime.nativeBrowserAvailable();
  if (!baseline) {
    process.env.PERRY_BROWSER_HEADED = "0";
    const redactionChat = await fresh("review-redaction-boundaries");
    await open(redactionChat, "/article");
    const boundarySecret = "sensitive-marker-" + "x".repeat(300);
    await browser.withBrowserView(redactionChat, () => browser.hostCommand("Network.setCookie", { name: "synthetic_boundary", value: boundarySecret, url: site }));
    await evaluate(redactionChat, `(() => {
      const secret = ${JSON.stringify(boundarySecret)};
      document.title = 't'.repeat(190) + secret;
      document.body.replaceChildren();
      const paragraph = document.createElement('p'); paragraph.textContent = 'p'.repeat(11960) + secret; document.body.append(paragraph);
      const form = document.createElement('form'), button = document.createElement('button');
      button.textContent = secret; button.setAttribute('aria-label', secret); form.append(button); document.body.append(form);
      const link = document.createElement('a'); link.href = location.origin + '/?token=' + secret; link.textContent = 'Boundary link'; document.body.append(link);
    })()`);
    const boundary = await mcp(redactionChat, { action: "look" });
    const boundaryControl = boundary.elements.find(element => element.kind === "button");
    const marker = boundarySecret.slice(0, 8);
    check("credential prefixes are redacted before label and link limits", !boundary.elements.some(element => element.label.includes(marker) || element.href?.includes(marker)) && boundary.elements.every(element => element.label.length <= 80 && (!element.href || element.href.length <= 200)));
    check("credential prefixes are redacted before title and text limits", !boundary.title.includes(marker) && !boundary.text.includes(marker) && boundary.title.length <= 200 && boundary.text.length <= 12000);
    const boundaryDescription = await browser.withAgentBrowser(redactionChat, boundary.identity, () => browser.describe(boundaryControl.ref));
    check("approval descriptions redact credentials before their label limits", !boundaryDescription.label.includes(marker) && !boundaryDescription.submitLabel?.includes(marker) && boundaryDescription.label.length <= 80);
    await evaluate(redactionChat, `document.querySelector('p').textContent=${JSON.stringify(boundarySecret.repeat(10) + "p".repeat(12050 - boundarySecret.length * 10) + boundarySecret)}`);
    const shrinking = await mcp(redactionChat, { action: "look" });
    check("earlier redactions never pull an incomplete credential tail across the raw source boundary", !shrinking.text.includes(marker) && shrinking.text.length <= 12000);
    await evaluate(redactionChat, `(() => {
      document.body.replaceChildren();
      const paragraph = document.createElement('p'); paragraph.textContent = 'p'.repeat(11880); document.body.append(paragraph);
      const frame = document.createElement('iframe'); frame.style.cssText='width:500px;height:200px';
      frame.onload=()=>window.reviewRedactionFrameLoaded=true; frame.srcdoc='<h1>'+${JSON.stringify(boundarySecret)}+'</h1>'; document.body.append(frame);
    })()`);
    await until(() => evaluate(redactionChat, "window.reviewRedactionFrameLoaded===true"));
    const combined = await mcp(redactionChat, { action: "look" });
    check("frame text is redacted before the combined text boundary", !combined.text.includes(marker) && combined.text.includes("[browser credential]") && combined.text.length <= 12000);
    await browser.withBrowserView(redactionChat, () => browser.hostCommand("Network.setCookie", { name: "synthetic_overlap", value: "Z" + boundarySecret[0], url: site }));
    await evaluate(redactionChat, `document.body.textContent=${JSON.stringify("Z" + boundarySecret)}`);
    const overlapping = await mcp(redactionChat, { action: "look" });
    check("overlapping credential spans never reveal the longer credential's tail", !overlapping.text.includes(boundarySecret.slice(1, 30)) && overlapping.text.includes("[browser credential]"));
    await browser.withBrowserView(redactionChat, () => browser.hostCommand("Network.deleteCookies", { name: "synthetic_overlap", url: site }));
    await browser.withBrowserView(redactionChat, () => browser.hostCommand("Network.deleteCookies", { name: "synthetic_boundary", url: site }));
    await close(redactionChat);
    const seed = await fresh("synthetic-owner-chrome");
    await browser.useBrowserProfile(seed, "private", false);
    browser.browserControl(seed).controller = "agent";
    await open(seed, "/article");
    const seedTab = browser.browserControl(seed).current;
    const nativeVersion = await (await fetch(`http://127.0.0.1:${seedTab.port}/json/version`)).json();
    const bridge = join(home, "synthetic-native-bridge");
    mkdirSync(bridge, { recursive: true });
    writeFileSync(join(bridge, "DevToolsActivePort"), `${seedTab.port}\n${new URL(nativeVersion.webSocketDebuggerUrl).pathname}\n`);
    const previousBridge = process.env.PERRY_CHROME_USER_DATA_DIR;
    process.env.PERRY_CHROME_USER_DATA_DIR = bridge;
    try {
      const connected = await fresh("connected-chrome-idle");
      const paused = await owner(connected, { action: "connectChrome" });
      const sessionPage = await owner(connected, { action: "navigate", identity: paused.identity, url: site + "/article" });
      await browser.withBrowserView(connected, () => browser.hostCommand("Network.setCookie", { name: "synthetic_owner_cookie", value: "synthetic-native-owner-cookie", url: site }));
      const importedManifest = join(browser.profileDirectory(connected), "perry-imports.json");
      mkdirSync(browser.profileDirectory(connected), { recursive: true });
      const manifestBytes = JSON.stringify({ [new URL(site).hostname]: { importedAt: Date.now(), source: "Synthetic previous Perry import", inspected: true } });
      writeFileSync(importedManifest, manifestBytes);
      let listSessionError, removeSessionError;
      try { await owner(connected, { action: "sessions", identity: sessionPage.identity }); } catch (error) { listSessionError = String(error.message); }
      try { await owner(connected, { action: "removeSession", identity: sessionPage.identity, site: new URL(site).hostname }); } catch (error) { removeSessionError = String(error.message); }
      const afterSessionActions = await browser.withBrowserView(connected, () => browser.hostCommand("Network.getCookies", { urls: [site] }));
      check("connected Chrome rejects Perry imported-session listing", Boolean(listSessionError) && /Disconnect.*Chrome/i.test(listSessionError));
      check("connected Chrome rejects Perry imported-session removal", Boolean(removeSessionError) && /Disconnect.*Chrome/i.test(removeSessionError));
      check("Perry session management cannot alter Chrome cookies or its stale local manifest", afterSessionActions.cookies.some(cookie => cookie.name === "synthetic_owner_cookie" && cookie.value === "synthetic-native-owner-cookie") && readFileSync(importedManifest, "utf8") === manifestBytes);
      await owner(connected, { action: "resume", identity: (await owner(connected, { action: "status" })).identity });
      const observed = await open(connected, "/article");
      const native = browser.browserControl(connected);
      check("Full access uses the explicitly connected Chrome session without repeated approval", !observed.error && observed.source === "chrome" && native.source === "chrome" && observed.text.includes("Understanding browser checks") && !rt.store.all("approvals").some(item => item.conversationId === connected && item.status === "pending"));
      check("explicit running Chrome retains its selected source instead of scheduling owned-browser idle shutdown", native.current.idle === null);
      const connectedRoot = native.root, anchor = native.current;
      const profilePeer = await fresh("synthetic-profile-peer");
      check("running Chrome does not mark a dormant Perry profile as in use", browser.browserProfiles(profilePeer).find(profile => profile.id === "personal")?.inUse === false);
      let profilePeerError;
      try { await browser.useBrowserProfile(profilePeer, "personal", false); } catch (error) { profilePeerError = String(error.message); }
      check("selecting a Perry profile does not consider an unrelated running Chrome connection its owner", !profilePeerError && native.root === connectedRoot && native.current === anchor);

      await owner(connected, { action: "takeover" });
      const releaseAnchor = await browser.withBrowserView(connected, () => browser.retainBrowserFocus());
      await owner(connected, { action: "newTab", identity: identity(connected) });
      const other = native.current;
      await owner(connected, { action: "status" });
      const previousSend = connectedRoot.ws.send;
      let visibilityRequest;
      connectedRoot.ws.send = function(payload) {
        const command = JSON.parse(String(payload));
        if (command.method === "Runtime.evaluate" && command.params.expression === 'document.visibilityState === "visible"' && command.sessionId === anchor.sessionId) visibilityRequest = command.id;
        return previousSend.call(this, payload);
      };
      try {
        const visibilityRace = async (label, alter, restore) => {
          visibilityRequest = undefined;
          native.current = other;
          for (const listener of anchor.listeners) listener("Runtime.bindingCalled", { name: "__perryVisibleTab" });
          if (!visibilityRequest) throw Error("Native visibility read did not start");
          const expectedEpoch = alter();
          await until(() => !connectedRoot.pending.has(visibilityRequest));
          await sleep(20);
          check(label, native.current === other && native.epoch === expectedEpoch);
          restore(); native.current = other;
        };
        await visibilityRace("native visibility cannot replace an owner action that began during its read", () => { native.ownerBusy = true; return native.epoch; }, () => { native.ownerBusy = false; });
        await visibilityRace("native visibility rejects a lease changed during its read", () => ++native.epoch, () => {});
        await visibilityRace("native visibility cannot resurrect a tab removed during its read", () => { native.connections.delete(anchor.targetId); return native.epoch; }, () => { native.connections.set(anchor.targetId, anchor); });
      } finally { connectedRoot.ws.send = previousSend; native.ownerBusy = false; native.connections.set(anchor.targetId, anchor); native.current = other; }

      let finishPending;
      const pendingTab = new Promise(resolve => { finishPending = resolve; });
      native.current = null; native.promise = pendingTab;
      const pendingEpoch = native.epoch;
      let activationCommands = 0;
      connectedRoot.ws.send = function(payload) { const command = JSON.parse(String(payload)); if (command.method === "Page.bringToFront") activationCommands++; return previousSend.call(this, payload); };
      try {
        const waitingStatus = owner(connected, { action: "status" });
        native.current = other; native.promise = Promise.resolve(other); finishPending(other);
        const resolvedStatus = await waitingStatus;
        check("status observes a resolved native attachment without activating its tab", resolvedStatus.identity?.tabId === other.targetId && native.epoch === pendingEpoch && activationCommands === 0);
      } finally { connectedRoot.ws.send = previousSend; native.current = other; native.promise = Promise.resolve(other); }
      await releaseAnchor();
      await owner(connected, { action: "closeTab", identity: identity(connected) });
      await until(() => native.current === anchor);
      await owner(connected, { action: "resume", identity: identity(connected) });
      const focusController = new AbortController();
      let heldEnable;
      connectedRoot.ws.send = function(payload) {
        const command = JSON.parse(String(payload));
        if (!heldEnable && command.method === "Emulation.setFocusEmulationEnabled" && command.params.enabled === true && command.sessionId === anchor.sessionId) { heldEnable = { payload, id: command.id }; return; }
        return previousSend.call(this, payload);
      };
      let survivingFocus;
      try {
        const cancelling = browser.withAgentBrowser(connected, identity(connected), async () => true, focusController.signal).then(() => ({ ok: true }), error => ({ error: String(error) }));
        await until(() => Boolean(heldEnable));
        const viewer = browser.withBrowserView(connected, () => browser.retainBrowserFocus()).then(release => ({ release }), error => ({ error: String(error) }));
        await until(() => anchor.focusHolds === 2);
        focusController.abort(new Error("Synthetic first focus holder cancelled"));
        await until(() => anchor.focusHolds < 2);
        if (connectedRoot.pending.has(heldEnable.id)) previousSend.call(connectedRoot.ws, heldEnable.payload);
        const [cancelled, survivor] = await Promise.all([cancelling, viewer]);
        survivingFocus = survivor.release;
        check("cancelling one focus waiter preserves a second waiter's shared native enable", Boolean(cancelled.error) && !survivor.error && anchor.focusHolds === 1 && native.root === connectedRoot);
      } finally { connectedRoot.ws.send = previousSend; await survivingFocus?.(); }
      await browser.useBrowserProfile(connected, "private", false);
      check("choosing a different profile in the same chat still releases its Chrome connection", native.source === "perry" && native.current === null);
      await browser.useBrowserProfile(connected, "personal", false);
      await owner(connected, { action: "connectChrome" });
      const transferring = browser.browserControl(connected), transferRoot = transferring.root;
      await browser.useBrowserProfile(profilePeer, "personal", true);
      check("transferring a Perry profile leaves unrelated running Chrome connected", transferring.source === "chrome" && transferring.root === transferRoot && transferring.current !== null);
      await close(connected);
      const original = await mcp(seed, { action: "look" });
      check("disconnecting explicit Chrome leaves the synthetic owner browser usable", !original.error && original.text.includes("Understanding browser checks"));
    } finally {
      if (previousBridge === undefined) delete process.env.PERRY_CHROME_USER_DATA_DIR;
      else process.env.PERRY_CHROME_USER_DATA_DIR = previousBridge;
      await close(seed);
    }
    process.env.PERRY_BROWSER_HEADED = "0";
    const readiness = await fresh("page-readiness");
    const opening = await open(readiness, "/readiness-open");
    check("open observes the result of a page's initial asynchronous request", opening.text.includes("Asynchronous page ready"));
    const mainImage = await open(readiness, "/readiness-main-image");
    check("a fast iframe cannot finish readiness before the main image load", mainImage.text.includes("Main image ready") && await evaluate(readiness, "window.frameFinishedBeforeImage === true"));
    for (const [label, expected] of [["Load result", "Asynchronous page ready"], ["Load failure", "Visible request failure"], ["Debounced result", "Asynchronous page ready"], ["Immediate action", "Immediate result"]]) {
      const page = await open(readiness, "/readiness"), started = Date.now();
      const result = await mcp(readiness, { action: "click", identity: page.identity, ref: page.elements.find(element => element.label === label).ref });
      check(`${label} returns its updated page`, !result.error && result.text?.includes(expected) && (label !== "Immediate action" || Date.now() - started < 4000));
    }
    const debouncePage = await open(readiness, "/readiness-debounce");
    const debounced = await mcp(readiness, { action: "type", identity: debouncePage.identity, ref: debouncePage.elements.find(element => element.label === "Debounced search").ref, text: "synthetic search" });
    check("a search debounced for 650ms observes its eventual request result", !debounced.error && debounced.text?.includes("Asynchronous page ready"));
    const polling = await open(readiness, "/readiness-polling");
    const mainStart = Date.now();
    const mainAction = await mcp(readiness, { action: "click", identity: polling.identity, ref: polling.elements.find(element => element.label === "Main immediate work").ref });
    check("sibling iframe polling does not delay a completed main-frame action", !mainAction.error && mainAction.text?.includes("Main action ready") && Date.now() - mainStart < 4000);
    const childStart = Date.now();
    const childAction = await mcp(readiness, { action: "click", identity: mainAction.identity, ref: mainAction.elements.find(element => element.label === "Relevant child work").ref });
    check("a relevant child request completes without waiting for its polling sibling", !childAction.error && childAction.text?.includes("Relevant child ready") && Date.now() - childStart < 6000);
    const streamPage = await open(readiness, "/readiness-stream-page"), streamStart = Date.now();
    const streaming = await mcp(readiness, { action: "click", identity: streamPage.identity, ref: streamPage.elements.find(element => element.label === "Connect stream").ref });
    check("a streaming response does not hold readiness until the request timeout", !streaming.error && streaming.text?.includes("Stream connected") && Date.now() - streamStart < 4000);
    const abortPage = await open(readiness, "/readiness"), controller = new AbortController();
    const listenerCount = browser.browserControl(readiness).current.listeners.size;
    const aborting = mcp(readiness, { action: "click", identity: abortPage.identity, ref: abortPage.elements.find(element => element.label === "Load result").ref }, controller.signal).catch(error => ({ error: String(error) }));
    await until(async () => await evaluate(readiness, "document.querySelector('h1').textContent") === "Loading placeholder");
    controller.abort(new Error("Synthetic browser stop"));
    const aborted = await aborting;
    check("request cancellation releases readiness and the action lease", Boolean(aborted.error) && !browser.browserControl(readiness).busy && browser.browserControl(readiness).current.listeners.size === listenerCount);
    const failedNavigation = await mcp(readiness, { action: "open", identity: identity(readiness), url: "http://127.0.0.1:1/" });
    check("a failed navigation releases its readiness listener", Boolean(failedNavigation.error) && browser.browserControl(readiness).current.listeners.size === listenerCount);
    const closingPage = await open(readiness, "/readiness");
    const closing = mcp(readiness, { action: "click", identity: closingPage.identity, ref: closingPage.elements.find(element => element.label === "Load result").ref }).catch(error => ({ error: String(error) }));
    await until(async () => await evaluate(readiness, "document.querySelector('h1').textContent") === "Loading placeholder");
    const closeStart = Date.now();
    await close(readiness);
    check("closing a tab interrupts the readiness wait promptly", Boolean((await closing).error) && !browser.browserControl(readiness).busy && Date.now() - closeStart < 5000);
    const frameChat = await fresh("frame-interactions");
    const framed = await open(frameChat, "/frames");
    for (const label of ["Same button", "Cross button", "Nested button", "Shadow button"]) {
      check(`${label} appears in the frame-aware observation`, framed.elements.some(element => element.label === label));
      const before = await mcp(frameChat, { action: "look" }), element = before.elements?.find(element => element.label === label);
      if (element) {
        const result = await mcp(frameChat, { action: "click", identity: before.identity, ref: element.ref });
        check(`${label} receives a real click in its own document`, !result.error && result.text?.includes(label.replace("button", "clicked")));
      }
    }
    let frameObservation = await mcp(frameChat, { action: "look" });
    const crossInput = frameObservation.elements?.find(element => element.label === "Cross input");
    if (crossInput) {
      const typed = await mcp(frameChat, { action: "type", identity: frameObservation.identity, ref: crossInput.ref, text: "frame-value" });
      check("typing targets a cross-origin frame", !typed.error && typed.text?.includes("Cross typed frame-value"));
      const choice = typed.elements.find(element => element.label === "Cross choice");
      const picked = await mcp(frameChat, { action: "choose", identity: typed.identity, ref: choice.ref, option: "Second" });
      check("selection targets a cross-origin frame", !picked.error && picked.text?.includes("Cross selected Second"));
    }
    const delayedStarted = Date.now();
    const delayedPage = await open(frameChat, "/frames");
    check("OOPIF navigation finishes without an orphan request timeout", Date.now() - delayedStarted < 8000);
    const delayedFrame = delayedPage.elements.find(element => element.label === "Cross button");
    if (delayedFrame) {
      await browser.withAgentBrowser(frameChat, delayedPage.identity, () => browser.describe(delayedFrame.ref));
      await browser.withBrowserView(frameChat, async () => {
        const targets = await browser.hostCommand("Target.getTargets");
        const child = targets.targetInfos.find(target => target.type === "iframe" && target.url.includes("name=Cross"));
        if (!child) throw Error("The cross-origin fixture did not create an out-of-process frame");
      });
      const delayedClickStarted = Date.now();
      const delayed = await mcp(frameChat, { action: "click", identity: delayedPage.identity, ref: delayedFrame.ref });
      check("cross-process frame actions wait for their delayed request", !delayed.error && delayed.text?.includes("Cross clicked") && Date.now() - delayedClickStarted < 8000);
    }
    frameObservation = await mcp(frameChat, { action: "look" });
    const password = frameObservation.elements?.find(element => element.label === "Cross password");
    check("frame password values never become observation labels", !JSON.stringify(frameObservation).includes("synthetic-frame-password-guard"));
    if (password) {
      const description = await browser.withAgentBrowser(frameChat, frameObservation.identity, () => browser.describe(password.ref));
      check("password descriptions do not expose their value", !JSON.stringify(description).includes("synthetic-frame-password-guard"));
      const secureLogin = await call("vault:save", { label: "Synthetic HTTPS frame login", url: `https://localhost:${service.address().port}`, username: "synthetic-secure-user", value: "synthetic-downgrade-secret", by: "owner" });
      const downgrade = await mcp(frameChat, { action: "sign_in", identity: frameObservation.identity, secretId: secureLogin.id, passwordRef: password.ref, usernameRef: frameObservation.elements.find(element => element.label === "Cross input").ref, submit: false });
      const afterDowngrade = await mcp(frameChat, { action: "look" });
      check("an HTTPS saved login is rejected on its HTTP iframe without filling", Boolean(downgrade.error) && !afterDowngrade.text.includes("Cross typed synthetic-secure-user") && !afterDowngrade.text.includes("Cross password changed"));
      frameObservation = afterDowngrade;
      const login = await call("vault:save", { label: "Synthetic frame login", url: `http://localhost:${service.address().port}`, username: "synthetic-frame-user", value: "synthetic-frame-secret", by: "owner" });
      const mismatched = await mcp(frameChat, { action: "sign_in", identity: frameObservation.identity, secretId: login.id, passwordRef: frameObservation.elements.find(element => element.label === "Cross password").ref, usernameRef: frameObservation.elements.find(element => element.label === "Parent username").ref, submit: false });
      const parentValue = await evaluate(frameChat, 'document.querySelector("input").value');
      report.frameLoginMismatch = { error: mismatched.error, parentUntouched: parentValue === "" };
      check("a frame login rejects fields from different documents", Boolean(mismatched.error) && parentValue === "");
    }
    const validLoginPage = await mcp(frameChat, { action: "look" });
    const validLogin = await call("vault:save", { label: "Synthetic HTTP frame login", url: `http://localhost:${service.address().port}`, username: "synthetic-http-user", value: "synthetic-http-secret", by: "owner" });
    const httpFilled = await mcp(frameChat, { action: "sign_in", identity: validLoginPage.identity, secretId: validLogin.id, usernameRef: validLoginPage.elements.find(element => element.label === "Cross input").ref, passwordRef: validLoginPage.elements.find(element => element.label === "Cross password").ref, submit: false });
    check("an explicit HTTP frame login fills its own fields without leaking its secret", !httpFilled.error && httpFilled.text.includes("Cross password changed") && !JSON.stringify(httpFilled).includes("synthetic-http-secret"));
    await browser.withBrowserView(frameChat, () => browser.hostCommand("Storage.setCookies", { cookies: [{ name: "synthetic_flag", value: "1", url: site }] }));
    const shortCookiePage = await mcp(frameChat, { action: "look" });
    const shortCookieLogin = await call("vault:save", { label: "Synthetic short cookie login", url: site, username: "synthetic-cookie-user", value: "synthetic-short-cookie-[secret].*-(1)", by: "owner" });
    const shortCookieFilled = await mcp(frameChat, { action: "sign_in", identity: shortCookiePage.identity, secretId: shortCookieLogin.id, usernameRef: shortCookiePage.elements.find(element => element.label === "Same input").ref, passwordRef: shortCookiePage.elements.find(element => element.label === "Same password").ref, submit: false });
    check("authorization uses native origin when a short cookie redacts the displayed address", !shortCookieFilled.error && shortCookieFilled.text?.includes("Same password changed") && !JSON.stringify(shortCookieFilled).includes("synthetic-short-cookie"));
    await browser.withBrowserView(frameChat, () => browser.hostCommand("Network.deleteCookies", { name: "synthetic_flag", url: site }));
    frameObservation = await mcp(frameChat, { action: "look" });
    const staleFrame = frameObservation.elements?.find(element => element.label === "Cross button");
    await evaluate(frameChat, 'document.getElementById("cross").remove()');
    if (staleFrame) {
      const staleResult = await mcp(frameChat, { action: "click", identity: frameObservation.identity, ref: staleFrame.ref });
      check("detached frame references cannot act", Boolean(staleResult.error));
    }
    const navigated = await open(frameChat, "/frames");
    const beforeNavigation = navigated.elements.find(element => element.label === "Cross button");
    if (beforeNavigation) {
      await evaluate(frameChat, 'document.getElementById("cross").src="/frames-child?name=Login"');
      await until(() => identity(frameChat).revision !== navigated.identity.revision);
      const old = await mcp(frameChat, { action: "click", identity: navigated.identity, ref: beforeNavigation.ref });
      check("a child-frame navigation invalidates old observation identities", Boolean(old.error));
    }
    const pendingFrame = await open(frameChat, "/frames");
    const pendingButton = pendingFrame.elements.find(element => element.label === "Cross button");
    if (pendingButton) {
      const requestsBefore = frameRequests, started = Date.now();
      const pendingAction = mcp(frameChat, { action: "click", identity: pendingFrame.identity, ref: pendingButton.ref });
      await until(() => frameRequests > requestsBefore);
      await evaluate(frameChat, 'document.getElementById("cross").remove()');
      const interrupted = await pendingAction;
      check("detaching an active cross-process frame interrupts its waiter", Boolean(interrupted.error) && Date.now() - started < 4000);
    }
    const challenged = await open(frameChat, "/frames-challenge"), frameSubmit = challenged.elements.find(element => element.label === "Challenge submit");
    check("embedded verification is returned as structured status", challenged.verification?.state === "required");
    if (frameSubmit) {
      const blockedFrame = await mcp(frameChat, { action: "click", identity: challenged.identity, ref: frameSubmit.ref });
      check("an embedded failed human check blocks submission", blockedFrame.blockedAction === true && !blockedFrame.text.includes("Challenge submitted"));
    }
    const beforeHidden = await open(frameChat, "/frames");
    const hiddenChoice = beforeHidden.elements.find(element => element.label === "Cross choice");
    await evaluate(frameChat, 'document.getElementById("cross").style.display="none"');
    const hiddenAction = await mcp(frameChat, { action: "choose", identity: beforeHidden.identity, ref: hiddenChoice.ref, option: "Second" });
    check("a previously visible iframe cannot be mutated after becoming hidden", Boolean(hiddenAction.error));
    const hiddenFrame = await open(frameChat, "/frames-hidden");
    check("hidden frame contents and checks do not enter observations", !hiddenFrame.verification && !hiddenFrame.elements.some(element => element.label === "Challenge submit") && !hiddenFrame.text.includes("Challenge frame content"));
    const parentCheck = await open(frameChat, "/frames-parent-challenge"), nestedSubmit = parentCheck.elements.find(element => element.label === "Login submit");
    if (!nestedSubmit) throw Error("Nested challenge fixture is missing its login submit");
    const parentBlocked = await mcp(frameChat, { action: "click", identity: parentCheck.identity, ref: nestedSubmit.ref });
    check("a nested submit also checks intermediate ancestor frames", parentBlocked.blockedAction === true && !parentBlocked.text.includes("Login submitted"));
    const shadowCheck = await open(frameChat, "/frames-shadow-challenge"), shadowSubmit = shadowCheck.elements.find(element => element.label === "Shadow guarded submit");
    if (!shadowSubmit) throw Error("Shadow challenge fixture is missing its submit");
    const shadowBlocked = await mcp(frameChat, { action: "click", identity: shadowCheck.identity, ref: shadowSubmit.ref });
    check("a shadow-contained check blocks its shadow form submission", shadowCheck.verification?.state === "required" && shadowBlocked.blockedAction === true && !shadowBlocked.text.includes("Shadow submitted"));
    const unrelatedPage = await open(frameChat, "/frames-unrelated");
    const unrelatedButton = unrelatedPage.elements.find(element => element.label === "Remove unrelated frame");
    const unrelated = await mcp(frameChat, { action: "click", identity: unrelatedPage.identity, ref: unrelatedButton.ref });
    check("removing an unrelated nested iframe does not cancel its parent's pending action", !unrelated.error && unrelated.text?.includes("Unrelated removal complete"));
    const initialFrame = await open(frameChat, "/frames-initial");
    check("opening waits for the initial out-of-process frame request", initialFrame.text.includes("Initial embedded request ready") && !initialFrame.text.includes("Embedded loading placeholder"));
    const linkPage = await open(frameChat, "/frames"), navigationLink = linkPage.elements.find(element => element.label === "Cross navigate link");
    const swapped = await mcp(frameChat, { action: "click", identity: linkPage.identity, ref: navigationLink.ref });
    report.frameNavigation = { error: swapped.error, declined: swapped.declined, text: swapped.text?.slice(0, 200) };
    check("a real OOPIF link can navigate into the parent's process", !swapped.error && swapped.text?.includes("Frame navigation arrived"));
    if (!swapped.error) {
      const reverse = await mcp(frameChat, { action: "click", identity: swapped.identity, ref: swapped.elements.find(element => element.label === "Return cross frame").ref });
      check("a local iframe can navigate into a new cross-process target", !reverse.error && reverse.elements?.some(element => element.label === "Cross navigate search"));
      if (!reverse.error) {
        const enterStarted = Date.now();
        const entered = await mcp(frameChat, { action: "type", identity: reverse.identity, ref: reverse.elements.find(element => element.label === "Cross navigate search").ref, text: "native-navigation", submit: true });
        check("Enter navigation survives an OOPIF execution-context swap promptly", !entered.error && entered.text?.includes("Frame navigation arrived") && Date.now() - enterStarted < 8000);
        check("a finished iframe navigation does not leave dashboard loading stuck", (await owner(frameChat, { action: "status" })).loading === false);
      }
    }
    for (const name of ["Cross", "Same"]) {
      const imagePage = await open(frameChat, "/frames");
      const imageLink = imagePage.elements.find(element => element.label === `${name} image link`);
      const imageReady = await mcp(frameChat, { action: "click", identity: imagePage.identity, ref: imageLink.ref });
      check(`a selected ${name} frame navigation waits for its image onload despite a fast child`, !imageReady.error && imageReady.text?.includes("Embedded image ready") && !imageReady.text.includes("Embedded image pending"));
    }
    const opacityReview = await open(frameChat, "/frames-review-opacity");
    check("an iframe below an opacity-zero ancestor is excluded", !opacityReview.text.includes("Invisible frame text") && !opacityReview.elements.some(element => element.label === "Invisible frame button"));
    const abortReviewChat = await fresh("frames-review-aborted-prepare");
    await browser.useBrowserProfile(abortReviewChat, "private", false);
    browser.browserControl(abortReviewChat).controller = "agent";
    await browser.withBrowserView(abortReviewChat, () => browser.hostTargets()); rememberChild(abortReviewChat);
    await browser.withBrowserView(abortReviewChat, () => browser.hostCommand("Page.navigate", { url: site + "/frames-review-host" }));
    await until(async () => await evaluate(abortReviewChat, "document.body?.textContent.includes('Abort host ready')"));
    const abortReviewTab = browser.browserControl(abortReviewChat).current, abortReview = new AbortController();
    const abortReviewSend = abortReviewTab.ws.send.bind(abortReviewTab.ws);
    let abortedAutoAttach = false;
    abortReviewTab.ws.send = data => {
      abortReviewSend(data);
      const command = JSON.parse(data);
      if (!abortedAutoAttach && command.method === "Target.setAutoAttach" && command.params.autoAttach) {
        abortedAutoAttach = true; abortReview.abort(Error("Synthetic stop after auto-attach dispatch"));
      }
    };
    try { await mcp(abortReviewChat, { action: "look" }, abortReview.signal).catch(() => {}); }
    finally { abortReviewTab.ws.send = abortReviewSend; }
    await evaluate(abortReviewChat, `window.reviewLoaded=false;window.addEventListener('message',e=>{if(e.data==='review-loaded')window.reviewLoaded=true});const f=document.createElement('iframe');f.src='http://localhost:${service.address().port}/frames-review-loaded';document.body.append(f)`);
    let frameAfterAbortLoaded = false;
    try { await until(async () => await evaluate(abortReviewChat, "window.reviewLoaded===true"), 3500); frameAfterAbortLoaded = true; } catch {}
    check("aborted frame preparation leaves future embedded scripts unpaused without another agent action", abortedAutoAttach && frameAfterAbortLoaded);
    const replacementReview = await mcp(abortReviewChat, { action: "look" });
    check("a replacement adapter works after aborted preparation", !replacementReview.error && replacementReview.text?.includes("Unpaused embedded document"));
    const staleAdapter = globalThis.__perryBrowserFrameControllers.get(abortReviewTab);
    let heldStopCommand, heldStopOnce = false;
    abortReviewTab.ws.send = data => {
      const command = JSON.parse(data);
      if (!heldStopOnce && !command.sessionId && command.method === "Target.setAutoAttach" && !command.params.autoAttach) {
        heldStopOnce = true; heldStopCommand = data; return;
      }
      abortReviewSend(data);
    };
    const releaseHeldStop = () => { if (heldStopCommand !== undefined) { const data = heldStopCommand; heldStopCommand = undefined; abortReviewSend(data); } };
    const staleStopped = browser.withBrowserView(abortReviewChat, () => staleAdapter.stop());
    const staleLooking = mcp(abortReviewChat, { action: "look" });
    let staleReplacement;
    try {
      await until(() => browser.browserControl(abortReviewChat).busy, 750);
      if (heldStopCommand === undefined) throw Error("Native auto-attach stop was not held before the agent lease");
      releaseHeldStop(); staleReplacement = await staleLooking; await staleStopped;
    } finally {
      abortReviewTab.ws.send = abortReviewSend; releaseHeldStop();
      await Promise.allSettled([staleStopped, staleLooking]);
    }
    check("a stale concurrent agent look is rejected when shutdown invalidates its lease", heldStopOnce && /Browser control changed/.test(staleReplacement.error ?? ""));
    await browser.withBrowserView(abortReviewChat, () => browser.snapshot());
    const stoppingAdapter = globalThis.__perryBrowserFrameControllers.get(abortReviewTab), attachOrder = [];
    abortReviewTab.ws.send = data => {
      const command = JSON.parse(data);
      if (!command.sessionId && command.method === "Target.setAutoAttach") attachOrder.push(command.params.autoAttach);
      abortReviewSend(data);
    };
    let concurrentReplacement;
    try {
      const stopped = browser.withBrowserView(abortReviewChat, () => stoppingAdapter.stop());
      concurrentReplacement = await browser.withBrowserView(abortReviewChat, () => browser.snapshot()); await stopped;
    } finally { abortReviewTab.ws.send = abortReviewSend; }
    report.adapterReplacement = { attachOrder, error: concurrentReplacement.error, text: concurrentReplacement.text, replaced: globalThis.__perryBrowserFrameControllers.get(abortReviewTab) !== stoppingAdapter };
    check("a concurrent adapter replacement waits for old native auto-attach shutdown", !concurrentReplacement.error && concurrentReplacement.text?.includes("Unpaused embedded document") && attachOrder.length === 2 && attachOrder[0] === false && attachOrder[1] === true && globalThis.__perryBrowserFrameControllers.get(abortReviewTab) !== stoppingAdapter);
    const freshReplacement = await mcp(abortReviewChat, { action: "look" });
    check("a fresh agent look succeeds after concurrent viewer replacement", !freshReplacement.error && freshReplacement.text?.includes("Unpaused embedded document"));
    await close(abortReviewChat);
    const chooseReviewChat = await fresh("frames-review-undispatched-choice");
    await browser.useBrowserProfile(chooseReviewChat, "private", false);
    browser.browserControl(chooseReviewChat).controller = "agent";
    const chooseReviewPage = await open(chooseReviewChat, "/frames-review-choice");
    const chooseReviewTab = browser.browserControl(chooseReviewChat).current, chooseTransport = chooseReviewTab.parent ?? chooseReviewTab;
    const choiceRef = chooseReviewPage.elements.find(element => element.label === "Review choice").ref;
    const choiceTarget = globalThis.__perryBrowserFrameControllers.get(chooseReviewTab).refs.get(choiceRef);
    const choiceSession = choiceTarget.frame.session.sessionId, choiceSend = chooseTransport.ws.send.bind(chooseTransport.ws);
    let choiceResolveDelayed = false, choiceMutationCommands = 0, choiceSwap;
    chooseTransport.ws.send = data => {
      const command = JSON.parse(data);
      if (command.sessionId === choiceSession && command.method === "Runtime.callFunctionOn") choiceMutationCommands++;
      if (!choiceResolveDelayed && command.sessionId === choiceSession && command.method === "DOM.resolveNode" && command.params.backendNodeId === choiceTarget.backendNodeId) {
        choiceResolveDelayed = true;
        const pending = chooseTransport.pending.get(command.id), deliver = pending.resolve;
        pending.resolve = value => {
          choiceSwap = (async () => {
            await evaluate(chooseReviewChat, `document.getElementById('choice').src='${site}/frames-review-arrived'`);
            await until(() => !chooseTransport.children?.has(choiceSession));
            deliver(value);
          })();
          choiceSwap.catch(error => pending.reject(error));
        };
      }
      choiceSend(data);
    };
    let undispatchedChoice;
    try { undispatchedChoice = await mcp(chooseReviewChat, { action: "choose", identity: chooseReviewPage.identity, ref: choiceRef, option: "Second" }); await choiceSwap; }
    finally { chooseTransport.ws.send = choiceSend; }
    report.undispatchedChoice = { resolveDelayed: choiceResolveDelayed, mutationCommands: choiceMutationCommands, error: undispatchedChoice.error };
    check("a renderer swap before choice dispatch is reported as an error", choiceResolveDelayed && choiceMutationCommands === 0 && Boolean(undispatchedChoice.error));
    const normalChoicePage = await open(chooseReviewChat, "/frames-review-choice");
    const normalChoice = await mcp(chooseReviewChat, { action: "choose", identity: normalChoicePage.identity, ref: normalChoicePage.elements.find(element => element.label === "Review choice").ref, option: "Second" });
    check("an issued choice can navigate its frame into another renderer", !normalChoice.error && normalChoice.text?.includes("Review renderer replacement"));
    const guardChoicePage = await open(chooseReviewChat, "/frames-review-choice?local");
    const guardChoiceRef = guardChoicePage.elements.find(element => element.label === "Review choice").ref;
    const guardTarget = globalThis.__perryBrowserFrameControllers.get(chooseReviewTab).refs.get(guardChoiceRef);
    await evaluate(chooseReviewChat, "window.reviewChoiceHidden=false;addEventListener('message',e=>{if(e.data==='choice-hidden')window.reviewChoiceHidden=true});document.getElementById('choice').contentWindow.postMessage('hide-choice','*')");
    await until(async () => await evaluate(chooseReviewChat, "window.reviewChoiceHidden"));
    let guardObjectId, nativeGuardException = false, guardSwap;
    chooseTransport.ws.send = data => {
      const command = JSON.parse(data);
      if ((command.sessionId ?? null) === (guardTarget.frame.session.sessionId ?? null)) {
        if (command.method === "DOM.resolveNode" && command.params.backendNodeId === guardTarget.backendNodeId) {
          const pending = chooseTransport.pending.get(command.id), deliver = pending.resolve;
          pending.resolve = value => { guardObjectId = value.object.objectId; deliver(value); };
        }
        if (guardObjectId && command.method === "Runtime.callFunctionOn" && command.params.objectId === guardObjectId) {
          const pending = chooseTransport.pending.get(command.id), deliver = pending.resolve;
          pending.resolve = value => {
            nativeGuardException = Boolean(value.exceptionDetails);
            guardSwap = (async () => {
              await evaluate(chooseReviewChat, `document.getElementById('choice').src='http://localhost:${service.address().port}/frames-review-arrived'`);
              await until(() => globalThis.__perryBrowserFrameControllers.get(chooseReviewTab).swaps.has(guardTarget.frame.id));
              deliver(value);
            })();
            guardSwap.catch(error => pending.reject(error));
          };
        }
      }
      choiceSend(data);
    };
    let guardedChoice;
    try { guardedChoice = await mcp(chooseReviewChat, { action: "choose", identity: guardChoicePage.identity, ref: guardChoiceRef, option: "Second" }); await guardSwap; }
    finally { chooseTransport.ws.send = choiceSend; }
    report.nativeChoiceGuard = { nativeException: nativeGuardException, error: guardedChoice.error };
    check("a known renderer guard exception cannot become success after a concurrent frame swap", nativeGuardException && Boolean(guardedChoice.error));
    await close(chooseReviewChat);
    const beforeReimport = await open(frameChat, "/frames"), liveTabBeforeReimport = browser.browserControl(frameChat).current;
    const transportBeforeReimport = liveTabBeforeReimport.parent ?? liveTabBeforeReimport;
    const routesBeforeReimport = transportBeforeReimport.children?.size ?? 0;
    const reimportUrl = new URL("../../convex/lib/browser.ts", import.meta.url);
    reimportUrl.searchParams.set("native-e2e-reimport", "frame-adapter");
    const reimported = await import(reimportUrl.href);
    const afterReimport = await reimported.withAgentBrowser(frameChat, beforeReimport.identity, () => reimported.snapshot());
    check("a separate module import reuses the existing live frame sessions", browser.browserControl(frameChat).current === liveTabBeforeReimport && transportBeforeReimport.children?.size === routesBeforeReimport && afterReimport.elements.some(element => element.label === "Cross input"));
    const reimportInput = afterReimport.elements.find(element => element.label === "Cross input");
    const reimportDescription = await browser.withAgentBrowser(frameChat, afterReimport.identity, () => browser.describe(reimportInput.ref));
    check("original and reimported modules share the current reference table", reimportDescription.label === "Cross input");
    const longUrl = await open(frameChat, "/frames-long-url");
    check("frame addresses are bounded metadata rather than repeated per control", longUrl.elements.every(element => !("frameUrl" in element)) && longUrl.frames.every(frame => frame.url.length <= 4096) && longUrl.frames.some(frame => frame.urlTruncated) && JSON.stringify(longUrl).length < 20000);
    const capacityStarted = Date.now();
    const capacity = await open(frameChat, "/frames-cap");
    report.frameCapacity = { available: capacity.frames.filter(frame => frame.available).length, unavailable: capacity.frames.filter(frame => !frame.available).length, omitted: capacity.omittedFrames };
    await until(async () => await evaluate(frameChat, "window.loadedFrames") === 35);
    check("frame capacity never leaves an unobserved renderer paused", capacity.text.includes("Capacity page ready") && (browser.browserControl(frameChat).current.children?.size ?? 0) <= 32 && capacity.elements.length <= 150);
    check("unobserved capacity frames do not create a request timeout", Date.now() - capacityStarted < 8000);
    check("capacity limits expose unavailable or omitted frame metadata", capacity.frames.some(frame => !frame.available) && capacity.frames.length <= 64);
    await close(frameChat);
    check("closing the browser evicts its shared adapter and signal", !globalThis.__perryBrowserFrameControllers?.has(liveTabBeforeReimport) && !globalThis.__perryBrowserFrameSignals?.has(liveTabBeforeReimport));
  }
  const defaultChat = await mode("agent default is windowless", undefined, false);
  const idle = idleCallbacks.get(browser.browserControl(defaultChat).current?.idle);
  check("agent-created browser retains bounded idle cleanup", Boolean(idle));
  await close(defaultChat);
  await close(await mode("explicit headless override remains headless", "0", false));
  if (desktop) {
    const desktopChat = await mode("explicit desktop override remains headed", "1", true);
    const desktopIdle = idleCallbacks.get(browser.browserControl(desktopChat).current?.idle);
    const beforeTakeover = identity(desktopChat);
    await owner(desktopChat, { action: "takeover" });
    desktopIdle?.();
    check("an old idle callback does not close a desktop browser after owner takeover", identity(desktopChat)?.sessionId === beforeTakeover.sessionId);
    await close(desktopChat);
  }
  process.env.PERRY_BROWSER_HEADED = "1";
  const panel = await fresh("panel-only");
  await owner(panel, { action: "start", nativeWindow: false }); rememberChild(panel);
  const panelVersion = await browser.withBrowserView(panel, () => browser.hostCommand("Browser.getVersion"));
  check("explicit panel-only mode overrides headed environment", windowless(panel) && !/HeadlessChrome/.test(panelVersion.userAgent) && (await owner(panel, { action: "status" })).nativeWindow === false);
  await close(panel);
  delete process.env.PERRY_BROWSER_HEADED;
  scopes.add("public-reader");
  await browser.withBrowserView("public-reader", () => browser.hostTargets()); rememberChild("public-reader");
  const publicVersion = await browser.withBrowserView("public-reader", () => browser.hostCommand("Browser.getVersion"));
  check("public reader stays headless and uses its private profile", windowless("public-reader") && !/HeadlessChrome/.test(publicVersion.userAgent) && browser.browserProfileId("public-reader") === "private");
  await close("public-reader");

  process.env.PERRY_BROWSER_HEADED = "0";
  const chat = await fresh("verification-lifecycle");
  const article = await open(chat, "/article");
  check("normal articles mentioning bot checks are not classified as challenges", !article.verification);
  const hidden = await open(chat, "/hidden");
  check("hidden widgets are not classified as active verification", !hidden.verification);
  const solved = await open(chat, "/solved");
  check("a solved widget does not remain blocked", !solved.verification);
  check("a widget token is not exposed in snapshot content", !JSON.stringify(solved).includes("synthetic-private-verification-token-483d"));
  const checking = await open(chat, "/checking");
  check("an automatic widget reports checking separately from failure", checking.verification?.state === "checking");
  const checkingAction = await mcp(chat, { action: "click", identity: checking.identity, ref: checking.elements.find(element => element.label === "Send code").ref });
  check("checking alone permits a legitimate form to start verification", !checkingAction.error && !checkingAction.blockedAction && await evaluate(chat, "window.submits") === 1);
  const framePage = await open(chat, "/iframe");
  check("a visible known verification iframe is identified without readable parent challenge text", framePage.verification?.state === "checking" && framePage.verification?.provider === "Cloudflare");
  const frameAction = await mcp(chat, { action: "click", identity: framePage.identity, ref: framePage.elements.find(element => element.label === "Send code").ref });
  check("a pending iframe does not deadlock a legitimate verification-triggering submit", !frameAction.error && !frameAction.blockedAction && await evaluate(chat, "window.submits") === 1);
  const deferredPage = await open(chat, "/deferred");
  check("a deferred-execution widget initially reports checking", deferredPage.verification?.state === "checking");
  const deferredAction = await mcp(chat, { action: "click", identity: deferredPage.identity, ref: deferredPage.elements.find(element => element.label === "Send code").ref });
  check("a legitimate submit starts deferred verification and clears its synthetic widget", !deferredAction.error && !deferredAction.blockedAction && !deferredAction.verification && await evaluate(chat, "window.submits") === 1 && await evaluate(chat, "document.querySelector('[name=cf-turnstile-response]').value.length > 0"));
  const required = await open(chat, "/required");
  check("a visible human-verification widget is identified", required.verification?.state === "required" && required.verification?.provider === "Cloudflare");
  const requiredAction = await mcp(chat, { action: "click", identity: required.identity, ref: required.elements.find(element => element.label === "Send code").ref });
  check("required human verification blocks agent form submission", requiredAction.blockedAction === true && await evaluate(chat, "window.submits") === 0);
  const rejectedToken = await open(chat, "/failed-token");
  check("visible verification failure takes precedence over a stale response token", rejectedToken.verification?.state === "failed");
  const failed = await open(chat, "/failed");
  check("failed browser verification is structured in the MCP snapshot", failed.verification?.state === "failed");
  check("password and verification token values are absent from snapshots", !JSON.stringify(failed).includes("synthetic-private-password-791a") && !JSON.stringify(rejectedToken).includes("synthetic-private-verification-token-483d"));
  const status = await owner(chat, { action: "status" });
  check("a site challenge remains distinct from a disconnected browser", status.state === "live" && status.verification?.state === "failed" && status.identity?.tabId === failed.identity.tabId);
  const retried = await mcp(chat, { action: "click", identity: failed.identity, ref: failed.elements.find(element => element.label === "Retry browser check").ref });
  check("a site-provided Retry control remains usable", !retried.error && !retried.blockedAction && await evaluate(chat, "window.retries") === 1 && await evaluate(chat, "window.submits") === 0);
  const blocked = await mcp(chat, { action: "click", identity: retried.identity, ref: retried.elements.find(element => element.label === "Send code").ref });
  check("a failed verification blocks form submission before any site request", blocked.blockedAction === true && await evaluate(chat, "window.submits") === 0);
  await evaluate(chat, "window.submits=0;document.querySelector('form').insertAdjacentHTML('beforeend','<input type=image alt=\"Send image\" style=\"width:100px;height:30px\">')");
  const imagePage = await mcp(chat, { action: "look" });
  const imageResult = await mcp(chat, { action: "click", identity: imagePage.identity, ref: imagePage.elements.find(element => element.label === "Send image").ref });
  check("image submit controls cannot submit a verification-blocked form", imageResult.blockedAction === true && await evaluate(chat, "window.submits") === 0);
  await evaluate(chat, "window.submits=0");
  const current = await mcp(chat, { action: "look" });
  const phone = current.elements.find(element => element.label === "Phone number");
  const typed = await mcp(chat, { action: "type", identity: current.identity, ref: phone.ref, text: "synthetic-owner-form-value" });
  check("ordinary form entry remains available before owner verification", !typed.error && await evaluate(chat, "document.getElementById('phone').value") === "synthetic-owner-form-value");
  const enter = await mcp(chat, { action: "type", identity: typed.identity, ref: typed.elements.find(element => element.label === "Phone number").ref, text: "synthetic-owner-form-value", submit: true });
  check("Enter cannot submit a verification-blocked form", enter.blockedAction === true && await evaluate(chat, "window.submits") === 0);
  await evaluate(chat, "window.submits=0");
  const savedPassword = "synthetic-vault-password-94de", savedUsername = "synthetic-vault-user";
  const savedLogin = await call("vault:save", { label: "Synthetic local verification login", url: site, username: savedUsername, value: savedPassword, by: "owner" });
  const beforeSignIn = await mcp(chat, { action: "look" });
  const savedSignIn = await mcp(chat, { action: "sign_in", identity: beforeSignIn.identity, secretId: savedLogin.id, usernameRef: beforeSignIn.elements.find(element => element.label === "Phone number").ref, passwordRef: beforeSignIn.elements.find(element => element.label === "Password").ref });
  const unusedLogin = (await call("vault:list")).find(entry => entry.id === savedLogin.id);
  check("saved-login automatic submission is blocked before revealing the vault entry", savedSignIn.blockedAction === true && !unusedLogin.lastUsedAt && await evaluate(chat, "window.submits") === 0 && await evaluate(chat, "document.getElementById('password').value") === "synthetic-private-password-791a");
  await evaluate(chat, "window.submits=0");
  const beforeFill = await mcp(chat, { action: "look" });
  const filled = await mcp(chat, { action: "sign_in", identity: beforeFill.identity, secretId: savedLogin.id, usernameRef: beforeFill.elements.find(element => element.label === "Phone number").ref, passwordRef: beforeFill.elements.find(element => element.label === "Password").ref, submit: false });
  check("explicit saved-login fill stays available without submitting a blocked form", !filled.error && !filled.blockedAction && await evaluate(chat, "document.getElementById('phone').value") === savedUsername && await evaluate(chat, "document.getElementById('password').value") === savedPassword && await evaluate(chat, "window.submits") === 0);
  check("saved-login fill does not expose the vault password in its result", !JSON.stringify(filled).includes(savedPassword));
  const restore = await mcp(chat, { action: "look" });
  await mcp(chat, { action: "type", identity: restore.identity, ref: restore.elements.find(element => element.label === "Phone number").ref, text: "synthetic-owner-form-value" });
  const generation = identity(chat);
  await owner(chat, { action: "takeover" });
  check("takeover blocks further agent actions until Resume", Boolean((await mcp(chat, { action: "look" })).error));
  const point = await evaluate(chat, "(() => {const box=document.getElementById('complete').getBoundingClientRect();return {x:box.x+box.width/2,y:box.y+box.height/2};})()");
  await owner(chat, { action: "click", identity: identity(chat), ...point });
  const ownerStatus = await owner(chat, { action: "status" });
  check("owner completion clears verification without reloading", !ownerStatus.verification && ownerStatus.identity?.sessionId === generation.sessionId && ownerStatus.identity?.tabId === generation.tabId);
  await owner(chat, { action: "resume", identity: identity(chat) });
  const resumed = await mcp(chat, { action: "look" });
  check("fresh look resumes in the same browser session and tab", !resumed.error && !resumed.verification && resumed.identity?.sessionId === generation.sessionId && resumed.identity?.tabId === generation.tabId);
  check("the entered form value survives owner completion and Resume", await evaluate(chat, "document.getElementById('phone').value") === "synthetic-owner-form-value");
  check("verification handling does not submit the sign-in form", await evaluate(chat, "window.submits") === 0);
  const stale = await mcp(chat, { action: "click", identity: failed.identity, ref: failed.elements.find(element => element.label === "Send code").ref });
  check("pre-takeover identities cannot act after verification recovery", Boolean(stale.error) && await evaluate(chat, "window.submits") === 0);
  const sent = await mcp(chat, { action: "click", identity: resumed.identity, ref: resumed.elements.find(element => element.label === "Send code").ref });
  check("ordinary Full-access submission works after verification completion", !sent.error && !sent.blockedAction && await evaluate(chat, "window.submits") === 1);
  const auto = await open(chat, "/auto");
  check("self-completing widgets initially report checking", auto.verification?.state === "checking");
  await until(async () => await evaluate(chat, "document.querySelector('[name=cf-turnstile-response]').value.length > 0"), 10000);
  const afterAuto = await mcp(chat, { action: "look" });
  check("a later observation clears a self-completed browser check", !afterAuto.verification && afterAuto.text.includes("Synthetic verification complete"));
  const approvalPage = await open(chat, "/solved");
  rt.store.patch(chat, { access: "ask" });
  const waitingSubmit = mcp(chat, { action: "click", identity: approvalPage.identity, ref: approvalPage.elements.find(element => element.label === "Send code").ref });
  await until(() => rt.store.all("approvals").some(entry => entry.conversationId === chat && entry.status === "pending"));
  const approval = rt.store.all("approvals").find(entry => entry.conversationId === chat && entry.status === "pending");
  const beforeFailure = identity(chat);
  await evaluate(chat, "document.querySelector('[name=cf-turnstile-response]').value='';document.body.insertAdjacentHTML('beforeend', '<p>Browser verification failed</p><button type=button>Retry browser check</button>')");
  const pageUnchanged = identity(chat)?.revision === beforeFailure.revision;
  if (!await call("approvals:decide", { key, id: approval._id, approved: true })) throw Error("Synthetic browser approval was refused");
  const afterApproval = await waitingSubmit;
  check("submission rechecks verification after approval even when page identity is unchanged", pageUnchanged && afterApproval.blockedAction === true && afterApproval.verification?.state === "failed" && await evaluate(chat, "window.submits") === 0);
  await open(chat, "/solved");
  await evaluate(chat, "document.getElementById('submit').type='button'");
  const changingPage = await mcp(chat, { action: "look" });
  const changingSubmit = mcp(chat, { action: "click", identity: changingPage.identity, ref: changingPage.elements.find(element => element.label === "Send code").ref });
  await until(() => rt.store.all("approvals").some(entry => entry.conversationId === chat && entry.status === "pending"));
  const changingApproval = rt.store.all("approvals").find(entry => entry.conversationId === chat && entry.status === "pending");
  const beforeChange = identity(chat);
  await evaluate(chat, "document.getElementById('submit').type='submit';document.querySelector('[name=cf-turnstile-response]').value='';document.body.insertAdjacentHTML('beforeend', '<p>Browser verification failed</p><button type=button>Retry browser check</button>')");
  if (!await call("approvals:decide", { key, id: changingApproval._id, approved: true })) throw Error("Synthetic changing-control approval was refused");
  const afterChange = await changingSubmit;
  check("click reclassifies a control that becomes a submit button while approval is pending", beforeChange.revision === changingPage.identity.revision && afterChange.blockedAction === true && await evaluate(chat, "window.submits") === 0);
  rt.store.patch(chat, { access: "full" });
  await call("dashboard:stopChat", { key, id: chat });
  check("a stopped turn cannot reuse its browser grant", Boolean((await mcp(chat, { action: "look" })).error));
  await close(chat);
} catch (error) {
  report.error = String(error.stack ?? error);
} finally {
  const cleanupErrors = [];
  for (const scope of scopes) {
    try { await browser?.withBrowserView(scope, async () => browser.closeBrowser()); } catch { cleanupErrors.push("Could not release a browser scope"); }
  }
  for (const child of children.values()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    try { await until(() => child.exitCode !== null || child.signalCode !== null, 6000); } catch { child.kill(); cleanupErrors.push("Browser needed forced teardown"); }
  }
  await rt?.stop(); sql?.close();
  service.closeAllConnections(); if (service.listening) await new Promise(resolve => service.close(resolve));
  for (const timer of idleCallbacks.keys()) nativeClearTimeout(timer);
  globalThis.setTimeout = nativeTimeout; globalThis.clearTimeout = nativeClearTimeout; globalThis.fetch = nativeFetch;
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  report.homeRemoved = !existsSync(home); report.cleanupErrors = cleanupErrors;
  report.passed = !report.error && !cleanupErrors.length && report.homeRemoved && Object.keys(report.checks).length > 0 && Object.values(report.checks).every(Boolean);
  save(); console.log(JSON.stringify({ passed: report.passed, checks: Object.keys(report.checks).length, failures: Object.entries(report.checks).filter(([, passed]) => !passed).map(([name]) => name), error: report.error, homeRemoved: report.homeRemoved }));
  if (!report.passed) process.exitCode = 1;
}
