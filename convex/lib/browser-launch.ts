import { PROFILE } from "./browser-paths";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PATHS } from "../../runner/home";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { type Session, type Tab, connect, evaluate, send } from "./browser-cdp";
import { disconnectChromeTab } from "./browser-chrome";
import { type Control, IDLE_MS, STARTUP_MS, checkLease, closingProfiles, context, control, pageChanged, profileDirectory, profileTransfers, retire, saveBrowserControl, states, withBrowserView } from "./browser-state";
import { browserViewport, hostCommand } from "./browser-tabs";

/** Perry's browser: finding and starting Chromium, windowless or in a desktop window, preparing its tabs, and closing it (browser.ts). */

/** A Chromium-family browser on this computer, or null. PERRY_BROWSER_PATH names one. */
export function findBrowser(): string | null {
  if (process.env.PERRY_BROWSER_PATH) return existsSync(process.env.PERRY_BROWSER_PATH) ? process.env.PERRY_BROWSER_PATH : null;
  const candidates = process.platform === "win32"
    ? [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean).flatMap((root) => [
      join(root!, "Google", "Chrome", "Application", "chrome.exe"),
      join(root!, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(root!, "Chromium", "Application", "chrome.exe"),
    ])
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Chromium.app/Contents/MacOS/Chromium"]
      : ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"].map((name) => spawnSync("which", [name], { encoding: "utf8" }).stdout?.trim()).filter(Boolean) as string[];
  return candidates.find((path) => existsSync(path)) ?? null;
}

/**
 * Headless Chrome calls itself HeadlessChrome in every request, and Google answers that with its
 * "unusual traffic" page. It is the same Chrome, so it starts with the user agent it has with a window
 * (--user-agent covers every request, the ones the browser itself makes included) and a screen larger
 * than its window, as a computer has, instead of headless's 800x600. --user-agent blanks the detailed
 * client hints (full version, architecture...), so every tab, popup, frame and worker gets them back
 * over CDP before it runs. Chrome only tells these once running, so they are saved per browser
 * version and the first start of a new version runs once more.
 */
const HEADLESS_SCREEN = "1920x1080";
const USER_AGENT_FILE = join(PROFILE, "user-agent.json");
const HINTS = ["architecture", "bitness", "formFactors", "fullVersionList", "model", "platformVersion", "wow64"];
// Headless builds that name themselves in the brands too are given Chrome's name there as well.
const brandList = z.array(z.object({ brand: z.string().max(100).transform(brand => brand.replace("HeadlessChrome", "Chrome")), version: z.string().max(50) })).max(10);
const userAgentMetadata = z.object({ brands: brandList, fullVersionList: brandList.optional(), platform: z.string().max(50), platformVersion: z.string().max(50).default(""), architecture: z.string().max(50).default(""), model: z.string().max(100).default(""), mobile: z.boolean(), bitness: z.string().max(10).optional(), wow64: z.boolean().optional(), formFactors: z.array(z.string().max(50)).max(10).optional() });
// `executable`: Chrome and Chromium of one version say the same `browser`, but not the same brands.
const savedAgent = z.object({ browser: z.string().max(200), executable: z.string().max(4096), userAgent: z.string().regex(/^[\x20-\x7e]{1,300}$/), metadata: userAgentMetadata.optional() });
type SavedAgent = z.infer<typeof savedAgent>;
/** What was saved for this browser, if it was saved for this one. */
function savedUserAgent(executable: string) {
  try {
    const saved = savedAgent.parse(JSON.parse(readFileSync(USER_AGENT_FILE, "utf8")));
    return saved.executable === executable ? saved : null;
  } catch { return null; }
}
/**
 * The client hints of a headless browser started without --user-agent; a loopback page is a secure
 * context, which they need. Null when this browser does not tell them: it then has the user agent only.
 */
async function learnClientHints(pageUrl: string, port: number): Promise<SavedAgent["metadata"] | null> {
  let page: Session | null = null;
  try {
    page = await connect(pageUrl);
    await send(page, "Page.navigate", { url: `http://127.0.0.1:${port}/json/version` });
    // The page is ready within a few frames; the hints resolve as soon as it is a secure context.
    for (let attempt = 0; attempt < 30; attempt++) {
      const hints = await evaluate<unknown>(page, `navigator.userAgentData?.getHighEntropyValues(${JSON.stringify(HINTS)}) ?? null`).catch(() => null);
      if (hints) return userAgentMetadata.safeParse(hints).data ?? null;
      await delay(100);
    }
    return null;
  } catch { return null; }
  finally { page?.ws.close(); }
}
/** Tabs, popups, frames and workers start paused until they have the client hints, so their first request has them. */
function restoreClientHints(root: Session, agent: SavedAgent & { metadata: NonNullable<SavedAgent["metadata"]> }) {
  const command = (sessionId: string | undefined, method: string, params: object = {}) => {
    try { root.ws.send(JSON.stringify({ id: ++root.next, method, params, ...(sessionId ? { sessionId } : {}) })); } catch { /* the browser closed */ }
  };
  // Each attached page or frame, with the sessions attached under it, so a detach forgets the whole subtree.
  const inside = new Map<string, Set<string>>(), parentOf = new Map<string, string>();
  const forget = (id: string) => {
    root.children?.delete(id);
    for (const inner of inside.get(id) ?? []) forget(inner);
    inside.delete(id);
    const parent = parentOf.get(id);
    if (parent) inside.get(parent)?.delete(id);
    parentOf.delete(id);
  };
  const watch = (session: Session) => session.listeners.add((method, params) => {
    const id = params.sessionId ? String(params.sessionId) : "";
    if (method === "Target.detachedFromTarget" && id) forget(id);
    if (method !== "Target.attachedToTarget" || !id) return;
    command(id, "Network.setUserAgentOverride", { userAgent: agent.userAgent, userAgentMetadata: agent.metadata });
    const type = params.targetInfo?.type;
    if (type === "page" || type === "iframe") {
      const child: Session = { ws: root.ws, parent: root, sessionId: id, next: 0, pending: root.pending, listeners: new Set() };
      (root.children ??= new Map()).set(id, child);
      if (session.sessionId) {
        parentOf.set(id, session.sessionId);
        let siblings = inside.get(session.sessionId);
        if (!siblings) inside.set(session.sessionId, siblings = new Set());
        siblings.add(id);
      }
      watch(child);
      command(id, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    }
    command(id, "Runtime.runIfWaitingForDebugger");
  });
  watch(root);
  command(undefined, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
}

/** Ends a browser started only to be started again, and waits for its exit, killing it after 5 s; false if it is still running after 10. */
async function stopped(child: ChildProcess): Promise<boolean> {
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (exited()) return true;
  const exit = new Promise<void>(resolve => child.once("exit", () => resolve()));
  const within = async (ms: number) => {
    const cancel = new AbortController();
    try { return await Promise.race([exit.then(() => true), delay(ms, false, { signal: cancel.signal })]); }
    finally { cancel.abort(); }
  };
  child.kill();
  if (await within(5000)) return true;
  child.kill("SIGKILL");
  return await within(5000);
}

async function launch(): Promise<Tab> {
  if (profileTransfers.has(profileDirectory(control().scope)) || closingProfiles.has(profileDirectory(control().scope))) throw new Error("This browser profile is closing or moving to another chat. Try again shortly.");
  const state = control();
  if ([...states.__perryBrowsers!.values()].some(other => other !== state && profileDirectory(other.scope) === profileDirectory(state.scope) && Boolean(other.promise || other.current))) throw new Error("This profile is open in another chat. Open Browser profiles and use it here, or select a different profile.");
  const epoch = state.epoch;
  const ensureCurrent = () => { checkLease(); if (state.epoch !== epoch) throw new Error("Browser closed while it was starting."); };
  let child: ChildProcess | null = null;
  let session: Session | null = null;
  let root: Session | null = null;
  try {
    state.source = "perry";
    state.id = randomUUID();
    const profile = profileDirectory(state.scope);
    (await import("../../server/browser-import")).recoverNativeImport(profile);
    const runtime = await import("../../server/browser-runtime");
    state.nativeWindow ??= process.env.PERRY_BROWSER_HEADED === "1";
    const path = await runtime.browserExecutable();
    ensureCurrent();
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    rmSync(join(profile, "DevToolsActivePort"), { force: true });
    let extensions: string[] = [];
    try { extensions = z.array(z.string().regex(/^Default\/PerryExtensions\/[a-p]{32}\/[\d._]+$/)).parse(JSON.parse(readFileSync(join(profile, "perry-extensions.json"), "utf8"))).map(path => join(profile, path)); } catch { /* none installed yet, or an unreadable list: start without extensions */ }
    const headless = !state.nativeWindow;
    let agent = headless ? savedUserAgent(path) : null;
    const signal = context.getStore()?.signal;
    let port = 0;
    let targets: Array<{ id: string; type: string; webSocketDebuggerUrl: string }> = [];
    for (let attempt = 0; ; attempt++) {
      // Let the OS choose an available port before launching regular Chrome.
      port = await new Promise<number>((resolve, reject) => {
        const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
          const address = probe.address();
          if (!address || typeof address === "string") { probe.close(); reject(new Error("The browser port is unavailable.")); return; }
          probe.close(error => error ? reject(error) : resolve(address.port));
        });
      });
      ensureCurrent();
      const started = child = spawn(/*turbopackIgnore: true*/ path, [
        `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "--no-first-run", "--no-default-browser-check",
        "--window-size=1280,900", ...(extensions.length ? [`--load-extension=${extensions.join(",")}`] : []),
        ...(headless ? ["--headless=new", `--screen-info={${HEADLESS_SCREEN}}`, ...(agent ? [`--user-agent=${agent.userAgent}`] : [])] : []), "about:blank",
      ], { stdio: "ignore", windowsHide: true });
      started.on("error", () => {});
      targets = [];
      const deadline = Date.now() + STARTUP_MS;
      while (Date.now() < deadline && !targets.some(target => target.type === "page")) {
        await delay(Math.min(150, deadline - Date.now()), undefined, { signal });
        ensureCurrent();
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const pollSignal = AbortSignal.any([AbortSignal.timeout(Math.min(500, remaining)), ...(signal ? [signal] : [])]);
        try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: pollSignal })).json() as typeof targets; } catch { /* DevTools is not listening yet: poll again */ }
        ensureCurrent();
        if (!started.pid || started.exitCode !== null || started.signalCode !== null) throw new Error("Perry's browser did not start. Check that the browser is installed and allowed to run.");
      }
      if (!targets.some(target => target.type === "page")) { started.kill(); throw new Error("Perry's browser did not open a tab within 60 seconds. Close it and try again."); }
      if (!headless) break;
      const version = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.any([AbortSignal.timeout(3000), ...(signal ? [signal] : [])]) }).then(answer => answer.json()).catch(() => null);
      ensureCurrent();
      const running = z.object({ Browser: z.string(), "User-Agent": z.string() }).safeParse(version).data;
      // A browser that no longer calls itself headless needs nothing saved: what was saved would only start it twice each time.
      if (running && !agent && !running["User-Agent"].includes("HeadlessChrome")) rmSync(USER_AGENT_FILE, { force: true });
      // Started with what was saved for this version, it does not call itself headless, or it cannot say: use it as it is.
      if (!running || attempt === 2 || agent?.browser === running.Browser || (!agent && !running["User-Agent"].includes("HeadlessChrome"))) break;
      // A new browser version (an update) starts once without the saved one, to learn its own.
      if (agent) agent = null;
      else {
        const metadata = await learnClientHints(targets.find(target => target.type === "page")!.webSocketDebuggerUrl, port);
        ensureCurrent();
        agent = savedAgent.parse({ browser: running.Browser, executable: path, userAgent: running["User-Agent"].replace("HeadlessChrome", "Chrome"), ...(metadata ? { metadata } : {}) });
        try {
          const temporary = `${USER_AGENT_FILE}.${process.pid}.tmp`;
          writeFileSync(temporary, JSON.stringify(agent), { mode: 0o600 });
          renameSync(temporary, USER_AGENT_FILE);
        } catch { /* not saved: learnt again at the next start */ }
      }
      // The next start uses the same profile, which this one holds until it has exited.
      if (!await stopped(started)) throw new Error("Perry's browser did not restart. Close it and try again.");
      ensureCurrent();
    }
    const page = targets.find((target) => target.type === "page")!;
    ensureCurrent();
    session = await connect(page.webSocketDebuggerUrl);
    ensureCurrent();
    const ownedChild = child;
    const tab: Tab = Object.assign(session, { targetId: page.id, child: ownedChild, port, idle: null });
    const gone = () => {
      if (state.current?.child !== ownedChild) return;
      state.promise = null; state.current = null; state.revision++; state.epoch++; state.controller = "owner"; saveBrowserControl(state.scope); state.error = "Browser host disconnected. Reopen it; previous tabs were lost.";
      state.nativeWindow = undefined;
      for (const session of state.connections.values()) { session.ws.close(); for (const waiting of session.pending.values()) waiting.reject(new Error("Perry's browser closed.")); }
      state.connections.clear(); state.root?.ws.close(); state.root = null;
    };

    child.on("exit", gone);
    state.current = tab; state.connections.set(tab.targetId, tab); state.error = null;
    await prepareTab(tab, state);
    const downloadDir = join(PATHS.files, "browser-downloads", createHash("sha256").update(state.scope).digest("hex"));
    mkdirSync(downloadDir, { recursive: true, mode: 0o700 });
    const version = z.object({ webSocketDebuggerUrl: z.string() }).parse(await (await fetch(`http://127.0.0.1:${port}/json/version`)).json());
    ensureCurrent();
    root = await connect(version.webSocketDebuggerUrl);
    ensureCurrent();
    state.root = root;
    root.ws.addEventListener("close", gone);
    if (agent?.metadata) restoreClientHints(root, { ...agent, metadata: agent.metadata });
    const downloadHost = root;
    root.listeners.add((method, params) => {
      if (state.root !== downloadHost) return;
      if (method === "Browser.downloadWillBegin") state.downloads.set(String(params.guid), { id: String(params.guid), name: String(params.suggestedFilename).slice(0, 200), state: "inProgress" });
      if (method === "Browser.downloadProgress") {
        const item = state.downloads.get(String(params.guid));
        if (item) {
          item.state = String(params.state);
          if (item.state === "completed") void withBrowserView(state.scope, async () => {
            const values = z.object({ cookies: z.array(z.object({ value: z.string() })) }).parse(await hostCommand("Storage.getCookies"));
            item.name = values.cookies.reduce((name, cookie) => cookie.value ? name.replaceAll(cookie.value, "[credential]") : name, item.name);
            await (await import("../../server/browser-files")).registerBrowserDownload(state.scope, item.id, item.name);
          }).catch(() => { if (state.root === downloadHost) state.error = "A browser download could not be registered. Refresh the browser view."; });
        }
        for (const [id, download] of state.downloads) {
          if (state.downloads.size <= 100) break;
          if (download.state !== "inProgress") state.downloads.delete(id);
        }
      }
    });
    await send(root, "Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: downloadDir, eventsEnabled: true });
    ensureCurrent();
    return tab;
  } catch (error) {
    session?.ws.close(); root?.ws.close(); child?.kill();
    if (state.epoch === epoch) {
      state.current = null; state.root = null; state.connections.clear();
      state.downloads.clear(); state.loading = false; state.dialog = null; state.upload = null;
      state.nativeWindow = undefined;
    }
    throw error;
  }
}

export async function prepareTab(tab: Tab, state: Control) {
  const tree = z.object({ frameTree: z.object({ frame: z.object({ id: z.string() }) }) }).parse(await send(tab, "Page.getFrameTree"));
  let mainFrameId = tree.frameTree.frame.id;
  tab.listeners.add((method, params) => {
    if (method === "Runtime.bindingCalled" && params.name === "__perryVisibleTab" && state.nativeWindow && state.current !== tab) {
      void withBrowserView(state.scope, async () => {
        if (state.connections.get(tab.targetId) !== tab || state.ownerBusy) return;
        const visible = await evaluate<boolean>(tab, 'document.visibilityState === "visible"');
        checkLease();
        if (!visible || state.current === tab || state.ownerBusy || state.connections.get(tab.targetId) !== tab) return;
        if (state.current?.idle) clearTimeout(state.current.idle);
        state.current = tab;
        state.controller = "owner"; state.private = true; state.epoch++; state.revision++;
        saveBrowserControl(state.scope);
      }).catch(() => {});
    }
    if (method === "Page.frameNavigated" && params.frame && !params.frame.parentId) { mainFrameId = String(params.frame.id); if (state.current === tab) pageChanged(state); }
    if (method === "Page.navigatedWithinDocument" && state.current === tab) pageChanged(state);
    if (method === "Page.frameStartedLoading" && params.frameId === mainFrameId && state.current === tab) state.loading = true;
    if (((method === "Page.frameStoppedLoading" && params.frameId === mainFrameId) || method === "Page.loadEventFired") && state.current === tab) state.loading = false;
    if (method === "Page.javascriptDialogOpening" && state.current === tab) state.dialog = { type: String(params.type), message: String(params.message).slice(0, 500) };
    if (method === "Page.javascriptDialogClosed") state.dialog = null;
    if (method === "Page.fileChooserOpened") state.upload = Number(params.backendNodeId);

  });
  if (!(state.nativeWindow ?? process.env.PERRY_BROWSER_HEADED === "1")) await send(tab, "Emulation.setDeviceMetricsOverride", { ...browserViewport(), deviceScaleFactor: 1, mobile: false });
  await send(tab, "Page.enable");
  await send(tab, "Runtime.enable");
  await send(tab, "Network.enable");
  if (state.nativeWindow) {
    await send(tab, "Runtime.addBinding", { name: "__perryVisibleTab" });
    const source = '(() => { if (window.__perryVisibleTabListener) document.removeEventListener("visibilitychange", window.__perryVisibleTabListener); const notify = () => { if (document.visibilityState === "visible" && typeof window.__perryVisibleTab === "function") window.__perryVisibleTab("visible"); }; window.__perryVisibleTabListener = notify; document.addEventListener("visibilitychange", notify); notify(); })()';
    const script = z.object({ identifier: z.string() }).parse(await send(tab, "Page.addScriptToEvaluateOnNewDocument", { source }));
    tab.visibilityScript = script.identifier;
    await send(tab, "Runtime.evaluate", { expression: source });
  }
  await send(tab, "Page.setInterceptFileChooserDialog", { enabled: true });
}
export async function tab(): Promise<Tab> {
  checkLease();
  const state = control();
  if (!state.promise) {
    const pending = launch().catch((error) => { if (state.promise === pending) state.promise = null; throw error; });
    state.promise = pending;
  }
  const launched = await state.promise;
  const current = state.current ?? launched;
  checkLease();
  if (current.idle) { clearTimeout(current.idle); current.idle = null; }
  if (state.source === "perry" && (!state.nativeWindow || state.controller === "agent")) current.idle = setTimeout(() => {
    current.idle = null;
    if (state.source !== "perry" || state.current !== current || (state.nativeWindow && state.controller === "owner")) return;
    void withBrowserView(state.scope, async () => closeBrowser());
  }, IDLE_MS);
  return current;
}

export function closeBrowser() {
  checkLease();
  const state = control();
  const current = state.promise;
  const root = state.root;
  const owned = state.source === "perry", connections = [...state.connections.values()];
  const profile = profileDirectory(state.scope);
  if (owned && current) closingProfiles.add(profile);
  const cleanup = state.source === "chrome" ? connections.map(open => disconnectChromeTab(state.scope, root!, open)) : [];
  state.promise = null; state.current = null; state.revision++; state.epoch++;
  state.ownerPointer = undefined;
  for (const open of connections) { if (open.idle) clearTimeout(open.idle); open.focusHolds = 0; }
  state.connections.clear(); state.root = null; state.ownedTargets.clear(); state.source = "perry";
  // A desktop window, chosen by the owner or by connecting Chrome, lasts until this browser closes.
  state.nativeWindow = undefined;
  state.downloads.clear(); state.dialog = null; state.upload = null; state.loading = false;
  const closing = owned && current ? withBrowserView(state.scope, async () => {
    try {
      const open = await current.catch(() => null);
      if (!open?.child) return;
      await send(root ?? open, "Browser.close").catch(() => {});
      for (let attempt = 0; open.child.exitCode === null && open.child.signalCode === null && attempt < 40; attempt++) await delay(100);
      if (open.child.exitCode === null && open.child.signalCode === null) open.child.kill();
    } finally {
      for (const open of connections) open.ws.close();
      root?.ws.close(); closingProfiles.delete(profile); retire(state);
    }
  }).catch(() => {}) : Promise.allSettled(cleanup).then(() => { root?.children?.clear(); root?.ws.close(); });
  retire(state);
  return closing;
}
