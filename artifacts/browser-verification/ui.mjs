import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openChat, sleep } from "../browser.ts";

if (!process.argv[2]) throw Error("Pass a disposable output directory");
const output = resolve(process.argv[2]);
mkdirSync(output, { recursive: true });
const home = mkdtempSync(join(tmpdir(), "perry-browser-verification-ui-"));
const key = "synthetic-browser-verification-ui-key";
process.env.PERRY_HOME = home;
process.env.DASHBOARD_KEY = key;
process.env.PERRY_CREDENTIAL_KEY = "97".repeat(32);
process.env.PERRY_CHROME_USER_DATA_DIR = join(home, "missing-native-chrome-bridge");
const report = { checks: {}, build: readFileSync(".next/BUILD_ID", "utf8").trim(), realChallengesCompleted: 0, modelTurnsStarted: 0, homeRemoved: false };
const save = () => writeFileSync(join(output, "result.json"), JSON.stringify(report, null, 2) + "\n");
const check = (name, passed) => { report.checks[name] = Boolean(passed); save(); assert.equal(Boolean(passed), true, name); };
save();
let runtime, database, server, browser, siteServer, browserCall;
let chat;
const completed = [];
let submitted = 0;
try {
  siteServer = createServer((request, response) => {
    const url = new URL(request.url, "http://fixture.local");
    if (url.pathname === "/complete") { completed.push(url.searchParams.get("value")); response.end("ok"); return; }
    if (url.pathname === "/submit") { submitted++; response.end("ok"); return; }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.setHeader("content-security-policy", "default-src 'self' 'unsafe-inline'; frame-src 'self' http://localhost:*; connect-src 'self'");
    if (url.pathname === "/bundle-parent") return response.end(`<!doctype html><title>Production module fixture</title><h1>Production module fixture</h1><iframe title="HTTP MCP frame" style="width:500px;height:280px" src="http://localhost:${siteServer.address().port}/bundle-child"></iframe>`);
    if (url.pathname === "/bundle-child") return response.end('<!doctype html><h1>HTTP MCP frame ready</h1><label>Bundle field<input aria-label="Bundle field" oninput="document.querySelector(\'h1\').textContent=\'Bundle typed \'+this.value"></label>');
    response.end(`<!doctype html><html><title>Local browser verification</title><body style="font:16px system-ui;margin:24px">
      <h1 style="font-size:24px">Local sign-in fixture</h1>
      <form onsubmit="event.preventDefault();fetch('/submit')">
        <label style="position:absolute;left:24px;top:68px">Phone number
          <input id="phone" aria-label="Phone number" style="display:block;width:260px;height:32px" oninput="document.body.style.backgroundColor=['rgb(240,40,40)','rgb(40,240,40)','rgb(40,40,240)'][this.value.length%3]">
        </label>
        <div class="cf-turnstile" style="position:absolute;left:24px;top:132px">Verify you are human</div>
        <input type="hidden" name="cf-turnstile-response">
        <p id="failure" style="position:absolute;left:24px;top:218px">We couldn't finish checking your browser. Retry the check to request a code.</p>
        <button id="complete" type="button" style="position:absolute;left:24px;top:170px;width:260px;height:36px" onclick="finish()">Complete synthetic verification</button>
        <button id="retry" type="button" style="position:absolute;left:24px;top:280px">Retry browser check</button>
        <button type="submit" style="position:absolute;left:24px;top:320px">Send code</button>
      </form><script>async function finish(){await fetch('/complete?value='+encodeURIComponent(document.querySelector('#phone').value));document.querySelector('[name=cf-turnstile-response]').value='synthetic-complete';document.querySelector('.cf-turnstile').remove();document.querySelector('#failure').remove();document.querySelector('#retry').remove();document.querySelector('h1').textContent='Synthetic verification complete';}</script>
    </body></html>`);
  });
  await new Promise(resolve => siteServer.listen(0, "127.0.0.1", resolve));
  const site = `http://127.0.0.1:${siteServer.address().port}`;
  const [{ Runtime }, { default: schema }, { modules }, { initializeCredentialEncryption }] = await Promise.all([
    import("../../server/runtime.ts"), import("../../convex/schema.ts"), import("../../server/modules.ts"), import("../../server/credential-encryption.ts"),
  ]);
  database = new DatabaseSync(join(home, "perry.sqlite"));
  initializeCredentialEncryption(database, home);
  runtime = new Runtime(database, schema, modules, { storageDir: join(home, "storage") });
  await runtime.stop();
  runtime.store.insert("installation", { defaultEngine: "codex", onboarding: "skipped", claimedAt: Date.now(), createdAt: Date.now() });
  chat = (await runtime.call("dashboard:createChat", { key }, { internal: true })).value;
  await runtime.stop(); database.close(); runtime = null; database = null;

  const probe = createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: resolve("."), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PERRY_PORT: String(port), PERRY_BROWSER_HEADED: "0", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", GROQ_API_KEY: "", GEMINI_API_KEY: "", PERRY_WAKE_DISABLED: "1" },
  });
  let log = "";
  for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { log = (log + chunk).slice(-12000); writeFileSync(join(output, "server.log"), log); });
  const until = async (predicate, label, timeout = 20000) => {
    const deadline = Date.now() + timeout;
    while (!await predicate()) { if (Date.now() > deadline) throw Error(`Timed out: ${label}`); await sleep(80); }
  };
  await until(async () => { if (server.exitCode !== null) throw Error(`Production server exited: ${log}`); return fetch(base).then(response => response.ok, () => false); }, "production server");
  browserCall = async request => {
    const response = await fetch(`${base}/api/browser`, { method: "POST", headers: { "content-type": "application/json", "x-perry-key": key, origin: base }, body: JSON.stringify({ conversationId: chat, request }), signal: AbortSignal.timeout(20000) });
    const data = await response.json();
    if (!response.ok) throw Error(data.error ?? `Browser API ${response.status}`);
    return data;
  };
  await browserCall({ action: "selectProfile", profileId: "private", transfer: false });
  let state = await browserCall({ action: "start", nativeWindow: false });
  await browserCall({ action: "navigate", identity: state.identity, url: site });
  await until(async () => { state = await browserCall({ action: "status" }); return state.verification?.state === "failed"; }, "local failed verification");
  const processes = process.platform === "win32"
    ? spawnSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:PERRY_HOME) } | Select-Object -ExpandProperty CommandLine"], { encoding: "utf8", windowsHide: true })
    : spawnSync("ps", ["-ax", "-o", "args="], { encoding: "utf8" });
  const command = processes.stdout?.split(/\r?\n/).find(line => line.includes(home) && line.includes("--user-data-dir="));
  const browserPort = Number(command?.match(/--remote-debugging-port=(\d+)/)?.[1]);
  if (!browserPort) throw Error("The synthetic browser's debugging port could not be located");
  const readField = async () => {
    const targets = await (await fetch(`http://127.0.0.1:${browserPort}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
    const target = targets.find(target => target.id === state.identity.tabId);
    if (!target) throw Error("Synthetic browser tab is missing");
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    try {
      await once(socket, "open", { signal: AbortSignal.timeout(5000) });
      const response = once(socket, "message", { signal: AbortSignal.timeout(5000) });
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "document.getElementById('phone').value", returnByValue: true } }));
      const [event] = await response;
      const result = JSON.parse(event.data);
      if (result.error || result.result?.exceptionDetails) throw Error("Synthetic browser field could not be read");
      return result.result.result.value;
    } finally { socket.close(); }
  };
  const enterBeforeTakeover = async text => {
    await browserCall({ action: "click", identity: state.identity, x: 100, y: 102 });
    await browserCall({ action: "text", identity: state.identity, text });
  };
  await enterBeforeTakeover("synthetic-form");
  const generation = state.identity;
  await browserCall({ action: "resume", identity: state.identity });
  process.env.PERRY_E2E_BROWSER ??= process.platform === "linux" ? "/usr/bin/google-chrome" : process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "C:/Program Files/Google/Chrome/Application/chrome.exe";
  browser = await openChat(base, key);
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const pageUntil = (expression, label = expression) => until(async () => {
    try { return await browser.evaluate(`Boolean(${expression})`); }
    catch (error) { if (/navigated or closed|Execution context was destroyed|Cannot find context/.test(String(error))) return false; throw error; }
  }, label);
  const click = async expression => {
    await pageUntil(`(() => { const el=${expression}; if(!el)return false; const r=el.getBoundingClientRect(); return r.width>0&&r.height>0&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)); })()`, "click target is reachable");
    const center = () => browser.evaluate(`(() => { const el=${expression}; if(!el) throw Error('Missing click target'); el.scrollIntoView({block:'nearest',behavior:'instant'}); const r=el.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...await center() });
    let at;
    await until(async () => {
      at = await browser.evaluate(`new Promise(resolve => requestAnimationFrame(() => {
        const el=${expression}; if(!el) { resolve(null); return; }
        const before=el.getBoundingClientRect();
        requestAnimationFrame(() => {
          const after=el.getBoundingClientRect();
          const x=after.x+after.width/2,y=after.y+after.height/2;
          resolve(el.isConnected&&!el.disabled&&after.width>0&&after.height>0
            &&['x','y','width','height'].every(key=>before[key]===after[key])
            &&el.contains(document.elementFromPoint(x,y)) ? {x,y} : null);
        });
      }))`);
      return Boolean(at);
    }, "click target is stable after hover and scrolling");
    report.lastClick = { target: expression, ...at }; save();
    await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1 });
    await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
  };
  const button = label => `Array.from(document.querySelectorAll('button')).find(el=>el.textContent.trim()===${JSON.stringify(label)})`;
  const panel = "document.querySelector('[aria-label=\"Live browser\"]')";
  const screenshot = async name => { const shot = await browser.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); writeFileSync(join(output, name), Buffer.from(shot.data, "base64")); };
  const checkVisible = async (name, expression) => check(name, await browser.evaluate(`(() => {const el=${expression};if(!el)return false;const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()`));
  if (process.argv.includes("--delayed-navigation")) {
    await browser.send("Network.enable");
    await browser.send("Network.emulateNetworkConditions", { offline: false, latency: 600, downloadThroughput: -1, uploadThroughput: -1 });
    await browser.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    report.navigationDelayMs = 600;
    report.cpuSlowdown = 4;
  }
  await browser.send("Page.navigate", { url: `${base}/chat/${chat}` });
  await pageUntil(`location.pathname===${JSON.stringify(`/chat/${chat}`)}&&document.readyState==='complete'&&document.querySelector('[data-chat-panel-toggle]')`, "requested chat document is ready");
  await browser.evaluate("document.fonts.ready.then(()=>true)");
  check("panel toggle belongs to the requested chat", await browser.evaluate(`location.pathname===${JSON.stringify(`/chat/${chat}`)}`));
  await click("document.querySelector('[data-chat-panel-toggle]')");
  await pageUntil("document.getElementById('chat-panel-open-browser')");
  await click("document.getElementById('chat-panel-open-browser')");
  await pageUntil(`${panel}?.textContent.includes('Site verification')`);
  check("failed website check is shown separately from disconnect", await browser.evaluate(`${panel}.textContent.includes('verification failed')&&!${panel}.textContent.includes('Disconnected')`));
  await checkVisible("desktop takeover control is reachable", button("Pause & take over"));
  await screenshot("desktop-site-verification.png");
  await click(button("Pause & take over"));
  await pageUntil(`${panel}?.dataset.browserState==='paused'&&document.querySelector('[role=application] img')?.complete`);
  check("dashboard takeover changes browser ownership", (await browserCall({ action: "status" })).state === "paused");
  check("desktop takeover preserves the previously entered field value", await readField() === "synthetic-form");
  check("paused guidance points to the page and Resume", await browser.evaluate(`${panel}.textContent.includes('page below')&&${panel}.textContent.includes('Resume Perry')`));
  const pageClick = async (x, y) => {
    const current = await browserCall({ action: "status" });
    const at = await browser.evaluate(`(() => {const r=document.querySelector('[role=application]').getBoundingClientRect();return{x:r.x+${x}*r.width/${current.viewport.width},y:r.y+${y}*r.height/${current.viewport.height}};})()`);
    await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1 });
    await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
  };
  await pageClick(100, 102);
  for (const type of ["keyDown", "keyUp"]) await browser.send("Input.dispatchKeyEvent", { type, key: "End", code: "End", windowsVirtualKeyCode: 35 });
  const previewColor = async () => browser.evaluate(`(async () => {
    const image=document.querySelector('[role=application] img');
    if(!image?.complete || !image.naturalWidth) return [];
    const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1;
    const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0,1,1,0,0,1,1);
    return [...ctx.getImageData(0,0,1,1).data].slice(0,3);
  })()`);
  for (let index = 0; index < 7; index++) {
    await browser.send("Input.insertText", { text: String(index) });
    await until(async () => await readField() === `synthetic-form${Array.from({ length: index + 1 }, (_, digit) => digit).join("")}`, "remote search field receives each edit");
    const dominant = ("synthetic-form".length + index + 1) % 3;
    await until(async () => { const color=await previewColor(); return color.length===3 && color.every((value, channel) => Math.abs(value-(channel===dominant?240:40))<12); }, `streamed pixels reflect search edit ${index + 1}`, 4000);
    check(`live preview updates after takeover edit ${index + 1}`, true);
  }
  await screenshot("desktop-live-input-preview.png");
  for (let index = 0; index < 7; index++) for (const type of ["keyDown", "keyUp"]) await browser.send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await until(async () => await readField() === "synthetic-form", "preview fixture edits are removed");
  await browser.send("Input.insertText", { text: "-retained" });
  await pageClick(140, 188);
  await until(() => completed.length === 1, "owner completes local button");
  check("streamed owner input and form value survive takeover", completed[0] === "synthetic-form-retained");
  await pageUntil(`!${panel}.textContent.includes('verification failed')`);
  check("verification banner clears after local completion", !(await browserCall({ action: "status" })).verification);
  check("desktop field value is retained before Resume", await readField() === "synthetic-form-retained");
  await checkVisible("desktop Resume control is reachable", button("Resume Perry"));
  await click(button("Resume Perry"));
  await pageUntil(`${panel}.textContent.includes('Perry has control')`);
  state = await browserCall({ action: "status" });
  check("Resume retains the same browser session and tab", state.state === "live" && state.identity.sessionId === generation.sessionId && state.identity.tabId === generation.tabId);
  check("desktop Resume preserves the entered field value", await readField() === "synthetic-form-retained");

  await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await pageUntil("document.querySelector('[data-chat-panel][data-panel-mode=sheet]')");
  await browserCall({ action: "takeover" });
  state = await browserCall({ action: "status" });
  await browserCall({ action: "navigate", identity: state.identity, url: site });
  await until(async () => { state = await browserCall({ action: "status" }); return state.verification?.state === "failed"; }, "mobile failed verification");
  const phoneGeneration = state.identity;
  await enterBeforeTakeover("phone-form");
  await browserCall({ action: "resume", identity: state.identity });
  await pageUntil(`${panel}?.textContent.includes('Site verification')`);
  await checkVisible("phone takeover control is reachable", button("Pause & take over"));
  check("phone recovery guidance fits without horizontal page overflow", await browser.evaluate(`document.documentElement.scrollWidth<=innerWidth&&${panel}.textContent.includes('Pause & take over')`));
  await screenshot("phone-site-verification.png");
  await click(button("Pause & take over"));
  await pageUntil(`${panel}?.dataset.browserState==='paused'&&document.querySelector('[role=application] img')?.complete`);
  check("phone takeover preserves the previously entered field value", await readField() === "phone-form");
  await pageClick(100, 102);
  for (const type of ["keyDown", "keyUp"]) await browser.send("Input.dispatchKeyEvent", { type, key: "End", code: "End", windowsVirtualKeyCode: 35 });
  await browser.send("Input.insertText", { text: "-retained" });
  await pageClick(140, 188);
  await until(() => completed.length === 2, "phone completes local button");
  check("phone owner input reaches the same browser page", completed[1] === "phone-form-retained");
  await pageUntil(`!${panel}.textContent.includes('verification failed')`);
  check("phone field value is retained before Resume", await readField() === "phone-form-retained");
  await checkVisible("phone Resume control is reachable", button("Resume Perry"));
  await click(button("Resume Perry"));
  await pageUntil(`${panel}.textContent.includes('Perry has control')`);
  state = await browserCall({ action: "status" });
  check("phone Resume retains the same browser session and tab", state.state === "live" && state.identity.sessionId === phoneGeneration.sessionId && state.identity.tabId === phoneGeneration.tabId);
  check("phone Resume preserves the entered field value", await readField() === "phone-form-retained");
  check("recovery never submits the sign-in form", submitted === 0);
  await browserCall({ action: "takeover" });
  state = await browserCall({ action: "status" });
  await browserCall({ action: "close", identity: state.identity });
  await pageUntil(`${panel}?.textContent.includes('Use running Chrome')`);
  check("Perry's own browser remains the primary choice", await browser.evaluate(`Boolean(${button("Open browser")})&&Boolean(${button("Use running Chrome")})`));
  if (process.argv.includes("--slow-dialog")) {
    await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await browser.send("Animation.enable");
    await browser.send("Animation.setPlaybackRate", { playbackRate: 0.1 });
    report.dialogPlaybackRate = 0.1;
  }
  await click(button("Use running Chrome"));
  const chromeSetup = "document.querySelector('[data-browser-chrome-setup]')";
  const chromeSetupReady = () => pageUntil(`${chromeSetup}&&!${chromeSetup}.hasAttribute('data-starting-style')&&${chromeSetup}.getAnimations().every(animation=>animation.playState==='finished')`, "native Chrome setup animation is finished");
  await pageUntil(`${chromeSetup}?.textContent.includes('chrome://inspect/#remote-debugging')`);
  check("Chrome setup explains native downloads and explicit connection", await browser.evaluate(`${chromeSetup}.textContent.includes('Downloads stay in Chrome')&&${chromeSetup}.textContent.includes('allow Chrome')`));
  check("Chrome setup fits the phone layout", await browser.evaluate("document.documentElement.scrollWidth<=innerWidth"));
  const chromeTouchGeometry = () => browser.evaluate(`(() => {const el=${button("Connect Chrome")};const popup=${chromeSetup};return {layoutHeight:el.offsetHeight,renderedHeight:el.getBoundingClientRect().height,scale:getComputedStyle(popup).scale,starting:popup.hasAttribute('data-starting-style'),animations:popup.getAnimations().map(animation=>animation.playState)};})()`);
  report.chromeTouchTargetBeforeSettled = await chromeTouchGeometry();
  await chromeSetupReady();
  await checkVisible("phone Chrome connection control is reachable", button("Connect Chrome"));
  report.chromeTouchTarget = await chromeTouchGeometry();
  save();
  check("phone Chrome connection has a touch-sized target", await browser.evaluate(`${button("Connect Chrome")}.getBoundingClientRect().height>=44`));
  for (let index = 0; index < 3; index++) {
    for (const type of ["keyDown", "keyUp"]) await browser.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await pageUntil(`${chromeSetup}.contains(document.activeElement)`);
    check(`Chrome setup keeps keyboard focus inside the dialog ${index + 1}`, await browser.evaluate(`${chromeSetup}.contains(document.activeElement)`));
  }
  for (const type of ["keyDown", "keyUp"]) await browser.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await pageUntil(`!${chromeSetup}`);
  await pageUntil("document.activeElement?.textContent.trim()==='Use running Chrome'");
  check("closing Chrome setup restores its initiating control", await browser.evaluate("document.activeElement?.textContent.trim()==='Use running Chrome'"));
  await click(button("Use running Chrome"));
  await pageUntil(`Boolean(${chromeSetup})`);
  await chromeSetupReady();
  await screenshot("phone-running-chrome-setup.png");
  await click(button("Connect Chrome"));
  await pageUntil(`${chromeSetup}?.textContent.includes('Enable remote debugging')`);
  check("a missing native bridge leaves a recoverable connection error", await browser.evaluate(`!${button("Connect Chrome")}.disabled&&${chromeSetup}.textContent.includes('Enable remote debugging')`));
  await screenshot("phone-running-chrome-error.png");
  await browser.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await pageUntil("innerWidth===1440");
  if (!await browser.evaluate(`Boolean(${button("Connect Chrome")})`)) await click(button("Use running Chrome"));
  await checkVisible("desktop Chrome connection control is reachable", button("Connect Chrome"));
  await screenshot("desktop-running-chrome-setup.png");
  const saved = new DatabaseSync(join(home, "perry.sqlite"));
  try { check("recovery does not start any model turn", saved.prepare("SELECT count(*) AS count FROM doc_codexTurns").get().count === 0); }
  finally { saved.close(); }
  const admin = async (path, args) => {
    const response = await fetch(`${base}/api/backend/admin`, { method: "POST", headers: { "content-type": "application/json", "x-perry-key": key, origin: base }, body: JSON.stringify({ path, args }), signal: AbortSignal.timeout(20000) });
    const data = await response.json();
    if (!response.ok) throw Error(data.error ?? "Fixture backend call failed");
    return data.value;
  };
  const token = "synthetic-production-browser-runner";
  await admin("runner:createToken", { name: "Synthetic HTTP browser runner", token });
  await admin("runner:checkIn", { token });
  await admin("engines:report", { token, engines: [{ kind: "codex", installed: true, signedIn: true, auth: {}, models: [] }] });
  chat = await admin("dashboard:createChat", { key });
  await admin("dashboard:setChatAccess", { key, id: chat, access: "full" });
  const runId = await admin("runs:start", { conversationId: chat, prompt: "Synthetic HTTP browser boundary" });
  const turn = await admin("codex:enqueueTurn", { conversationId: chat, runId, engine: "codex", prompt: "Synthetic HTTP browser boundary", instructions: "Native local fixture only; no model process", policy: "queue" });
  const claimed = await admin("codex:claimTurn", { token, id: turn });
  if (!claimed?.mcpGrant) throw Error("Synthetic HTTP browser turn was not claimable");
  await admin("codex:setResume", { token, id: turn, cursor: "synthetic-http-browser-boundary" });
  report.syntheticMcpTurns = 1;
  state = await browserCall({ action: "start", nativeWindow: false });
  await browserCall({ action: "navigate", identity: state.identity, url: `${site}/bundle-parent` });
  state = await browserCall({ action: "status" });
  await browserCall({ action: "resume", identity: state.identity });
  await browser.send("Page.navigate", { url: `${base}/chat/${chat}` });
  await pageUntil(`location.pathname===${JSON.stringify(`/chat/${chat}`)}&&document.readyState==='complete'&&document.querySelector('[data-chat-panel-toggle]')`);
  if (!await browser.evaluate("document.querySelector('[data-chat-panel-toggle]').getAttribute('aria-pressed')==='true'")) await click("document.querySelector('[data-chat-panel-toggle]')");
  if (!await browser.evaluate(`Boolean(${panel})`)) {
    await pageUntil("document.getElementById('chat-panel-open-browser')");
    await click("document.getElementById('chat-panel-open-browser')");
  }
  await pageUntil(`${panel}?.textContent.includes('Perry has control')`);
  const mcp = async args => {
    const response = await fetch(`${base}/api/backend/http/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-perry-chat": chat, "x-perry-turn": turn, "x-perry-grant": claimed.mcpGrant }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "browser", arguments: args } }), signal: AbortSignal.timeout(20000) });
    const rpc = await response.json(), text = rpc.result?.content?.find(part => part.type === "text")?.text;
    if (!text || rpc.result.isError) throw Error(text ?? "Production HTTP MCP returned no result");
    const parsed = JSON.parse(text);
    return parsed.untrusted ? parsed.result : parsed;
  };
  const looked = await mcp({ action: "look" });
  const input = looked.elements.find(element => element.label === "Bundle field");
  check("production HTTP MCP observes the owner API's cross-process frame", Boolean(input?.frameId) && looked.source === "perry");
  const typed = await mcp({ action: "type", identity: looked.identity, ref: input.ref, text: "from HTTP MCP" });
  check("production bundles share native frame references for real input", typed.text.includes("Bundle typed from HTTP MCP"));
  state = await browserCall({ action: "status" });
  check("owner API retains the HTTP MCP browser session", state.identity.sessionId === typed.identity.sessionId && state.identity.tabId === typed.identity.tabId);
  await screenshot("desktop-http-mcp-frame.png");
  check("dashboard has no uncaught browser exceptions", browser.errors.length === 0);
} catch (error) {
  report.error = String(error.stack ?? error);
  if (browser) {
    report.page = await browser.evaluate("document.body.innerText.slice(-5000)").catch(() => "unavailable");
    report.panelAtFailure = await browser.evaluate(`({path:location.pathname,ready:document.readyState,togglePressed:document.querySelector('[data-chat-panel-toggle]')?.getAttribute('aria-pressed'),stored:localStorage.getItem('perry.panel')})`).catch(() => "unavailable");
    try { const shot = await browser.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); writeFileSync(join(output, "failure.png"), Buffer.from(shot.data, "base64")); } catch {}
  }
} finally {
  if (browserCall && chat) {
    try { await browserCall({ action: "takeover" }); const state = await browserCall({ action: "status" }); if (state.identity) await browserCall({ action: "close", identity: state.identity }); }
    catch (error) { report.browserCloseError = String(error); }
  }
  browser?.close();
  if (server?.pid && server.exitCode === null) {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else { server.kill(); await new Promise(resolve => server.once("exit", resolve)); }
  }
  await runtime?.stop(); database?.close();
  if (siteServer) { siteServer.closeAllConnections(); await new Promise(resolve => siteServer.close(resolve)); }
  try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch (error) { report.cleanupError = String(error); }
  report.homeRemoved = !existsSync(home);
  report.passed = !report.error && report.homeRemoved && !report.cleanupError && !report.browserCloseError && Object.values(report.checks).every(Boolean);
  save();
  console.log(JSON.stringify(report));
  if (!report.passed) process.exitCode = 1;
}
