import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { BrowserIdentity, BrowserVerification } from "../../lib/browser-protocol";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME, PATHS } from "../../runner/home";
import { homedir } from "node:os";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

/**
 * Perry's own browser (issue #105): a Chrome (or Edge, or Chromium) with a
 * profile of its own in Perry's home by default, driven over the
 * DevTools protocol the way OpenClaw drives one. It runs without a window and
 * the dashboard's browser panel shows it; a local owner can open a desktop
 * window instead. PERRY_BROWSER_HEADED=1 makes the window the default.
 * Cookies and sign-ins stay in that profile. A local owner can instead
 * explicitly connect running Chrome through its native debugging bridge.
 *
 * Chat-scoped tabs, kept between calls and turns so a task can go step by step. It
 * starts when first used; Perry-managed browsers close after IDLE_MS unused.
 * Explicit Chrome connections remain until disconnected. What a page shows
 * is described with numbered elements (links, buttons, boxes) to act on by
 * number.
 */

const PROFILE = join(HOME, "browser");
type Control = {
  leases: number; viewers: number;
  scope: string; ownerBusy: boolean; sessionApprovalEpoch: number; id: string; revision: number; epoch: number; controller: "agent" | "owner";
  root: Session | null; promise: Promise<Tab> | null; current: Tab | null; busy: boolean; private: boolean;
  loading: boolean; error: string | null; dialog: { type: string; message: string } | null;
  upload: number | null; downloads: Map<string, { id: string; name: string; state: string }>;
  connections: Map<string, Tab>;
  source: "perry" | "chrome"; ownedTargets: Set<string>;
  viewport?: { width: number; height: number };
  nativeWindow?: boolean;
  ownerPointer?: { tabId: string; x: number; y: number; buttons: number };
};
type Lease = { control: Control; controller: "agent" | "owner" | "viewer"; revision: number; epoch: number; started: boolean; signal?: AbortSignal };
const states = (globalThis as typeof globalThis & { __perryBrowsers?: Map<string, Control>; __perryBrowserContext?: AsyncLocalStorage<Lease>; __perryBrowserProfileTransfers?: Set<string>; __perryBrowserClosingProfiles?: Set<string> });
const context = states.__perryBrowserContext ??= new AsyncLocalStorage<Lease>();
states.__perryBrowsers ??= new Map();
const profileTransfers = states.__perryBrowserProfileTransfers ??= new Set<string>();
const closingProfiles = states.__perryBrowserClosingProfiles ??= new Set<string>();
function control(scope = context.getStore()?.control.scope ?? "public-reader"): Control {
  const lease = context.getStore();
  if (lease?.control.scope === scope) {
    lease.control.leases ??= 0; lease.control.viewers ??= 0;
    return lease.control;
  }
  let found = states.__perryBrowsers!.get(scope);
  if (!found) {
    if (states.__perryBrowsers!.size >= 100) for (const old of states.__perryBrowsers!.values()) retire(old);
    let saved: { controller: "agent" | "owner"; private: boolean; error?: string } = { controller: "agent", private: false };
    try { saved = z.object({ controller: z.enum(["agent", "owner"]), private: z.boolean(), error: z.string().optional() }).parse(JSON.parse(readFileSync(/*turbopackIgnore: true*/ join(controlDirectory(scope), "perry-control.json"), "utf8"))); }
    catch (error) {
      // Missing until the browser is first taken over or made private. Anything else (bad JSON, a field that does not
      // validate) silently resets the chat's browser to the agent and not private, so it is worth a line in the log.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[perry] browser: ignored an unreadable perry-control.json for a chat; it starts as the agent's and not private: ${String(error)}`);
    }
    found = { scope, leases: 0, viewers: 0, ownerBusy: false, sessionApprovalEpoch: -1, id: randomUUID(), revision: 0, epoch: 0, controller: saved.controller, root: null, promise: null, current: null, busy: false, private: saved.private, loading: false, error: saved.error ?? null, dialog: null, upload: null, downloads: new Map(), connections: new Map(), source: "perry", ownedTargets: new Set() };
    states.__perryBrowsers!.set(scope, found);
  }
  found.leases ??= 0; found.viewers ??= 0;
  return found;
}
function retire(state: Control) {
  if (state.busy || state.ownerBusy || state.leases || state.viewers || state.promise || state.current || state.root || state.connections.size || states.__perryBrowsers!.get(state.scope) !== state) return;
  if (state.controller !== "agent" || state.private || state.error) {
    try { persistControl(state); } catch { return; }
  }
  state.downloads.clear();
  states.__perryBrowsers!.delete(state.scope);
}
/** A streaming viewer pins its scope until cancellation, independently of individual frame reads. */
export function retainBrowserView(scope: string): () => void {
  const state = control(scope);
  state.viewers++;
  let released = false;
  return () => { if (!released) { released = true; state.viewers--; retire(state); } };
}
function controlDirectory(scope: string) { return join(PROFILE, "chats", createHash("sha256").update(scope).digest("hex")); }
export function browserProfileId(scope: string): string {
  if (scope === "public-reader") return "private";
  try { return z.string().regex(/^(personal|private|[a-f0-9-]{36})$/).parse(JSON.parse(readFileSync(join(controlDirectory(scope), "profile.json"), "utf8")).id); } catch { /* missing or unreadable: inferred from the profile folder below */ }
  return existsSync(join(controlDirectory(scope), "Default")) ? "private" : "personal";
}
function profileLocations(): Record<string, string> {
  try { return z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)).parse(JSON.parse(readFileSync(join(PROFILE, "profile-locations.json"), "utf8"))); } catch { return {}; }
}
export function profileDirectory(scope: string) {
  const id = browserProfileId(scope), legacy = profileLocations()[id];
  return id === "private" ? controlDirectory(scope) : legacy ? join(PROFILE, "chats", legacy) : join(PROFILE, "profiles", id);
}
const profileNames = () => {
  try { return z.record(z.string(), z.string().max(80)).parse(JSON.parse(readFileSync(join(PROFILE, "profile-names.json"), "utf8"))); } catch { return {}; }
};
export function browserProfiles(scope: string) {
  const names = { personal: "Personal", ...profileNames() };
  const promoted = Object.values(profileLocations()).includes(createHash("sha256").update(scope).digest("hex"));
  return [...(promoted ? [] : [{ id: "private", name: "This chat only", inUse: false }]), ...Object.entries(names).filter(([id]) => /^(personal|[a-f0-9-]{36})$/.test(id)).map(([id, name]) => ({ id, name, inUse: [...states.__perryBrowsers!.values()].some(state => state.source === "perry" && state.scope !== scope && browserProfileId(state.scope) === id && Boolean(state.promise || state.current)) }))];
}
export function createBrowserProfile(name: string) {
  const names = profileNames();
  if (!name.trim() || name.length > 80 || Object.keys(names).length >= 20) throw new Error("This profile needs a name; up to 20 profiles can be saved.");
  const id = randomUUID(); names[id] = name.trim();
  mkdirSync(PROFILE, { recursive: true, mode: 0o700 });
  const temp = join(PROFILE, "profile-names.json.tmp");
  writeFileSync(temp, JSON.stringify(names), { mode: 0o600 });
  renameSync(temp, join(PROFILE, "profile-names.json"));
  return id;
}
export async function saveBrowserProfile(scope: string, name: string) {
  const id = createBrowserProfile(name);
  if (browserProfileId(scope) === "private") {
    await useBrowserProfile(scope, "private", false);
    // Chrome's OS-backed cookie encryption can bind a legacy profile to its path.
    const locations = profileLocations(); locations[id] = createHash("sha256").update(scope).digest("hex");
    const temp = join(PROFILE, "profile-locations.json.tmp");
    writeFileSync(temp, JSON.stringify(locations), { mode: 0o600 });
    renameSync(temp, join(PROFILE, "profile-locations.json"));
    await useBrowserProfile(scope, id, false);
  }
  return id;
}
export async function useBrowserProfile(scope: string, id: string, transfer: boolean) {
  if (!browserProfiles(scope).some(profile => profile.id === id)) throw new Error("This profile no longer exists.");
  const selecting = control(scope);
  if (selecting.busy || selecting.ownerBusy) throw new Error("Another browser action is still running. Wait for it to finish.");
  const location = profileLocations()[id];
  const destination = id === "private" ? controlDirectory(scope) : location ? join(PROFILE, "chats", location) : join(PROFILE, "profiles", id);
  const source = profileDirectory(scope);
  if ([source, destination].some(path => profileTransfers.has(path) || closingProfiles.has(path))) throw new Error("A browser profile is still closing or moving. Try again shortly.");
  profileTransfers.add(source); profileTransfers.add(destination);
  try {
    const affected = [...states.__perryBrowsers!.values()].filter(state => (state.scope === scope || (state.source === "perry" && profileDirectory(state.scope) === destination)) && Boolean(state.promise || state.current));
    if (affected.some(state => state.busy || state.ownerBusy)) throw new Error("Another browser action is still running. Wait for it to finish.");
    if (!transfer && affected.some(state => state.scope !== scope)) throw new Error("This profile is open in another chat. Use it here to transfer its browser.");
    for (const state of affected) {
      const pending = state.promise;
      state.controller = "owner"; state.private = true; state.epoch++; persistControl(state);
      const open = await pending?.catch(() => null);
      if (open?.child && state.source === "perry") {
        await withBrowserView(state.scope, () => send(state.root ?? open, "Browser.close")).catch(() => {});
        for (let attempt = 0; open.child.exitCode === null && open.child.signalCode === null && attempt < 40; attempt++) await delay(100);
      }
      await withBrowserView(state.scope, async () => closeBrowser());
      const child = await pending?.then(tab => tab.child, () => null);
      if (child) for (let attempt = 0; child.exitCode === null && child.signalCode === null && attempt < 40; attempt++) await delay(100);
      if (child && child.exitCode === null && child.signalCode === null) throw new Error("This profile is still closing. Try again shortly.");
    }
    const folder = controlDirectory(scope); mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, "profile.json"), JSON.stringify({ id }), { mode: 0o600 });
    selecting.controller = "owner"; selecting.private = true; selecting.epoch++; persistControl(selecting);
  } finally { profileTransfers.delete(source); profileTransfers.delete(destination); }
}
export function identity(scope?: string): BrowserIdentity | null {
  const state = control(scope);
  return state.current ? { sessionId: state.id, tabId: state.current.targetId, revision: state.revision } : null;
}
export function checkIdentity(expected: BrowserIdentity, scope?: string) {
  const actual = identity(scope);
  if (!actual || actual.sessionId !== expected.sessionId || actual.tabId !== expected.tabId || actual.revision !== expected.revision) throw new Error("The browser page changed. Look again before acting.");
}
function checkLease() {
  const lease = context.getStore();
  lease?.signal?.throwIfAborted();
  if (lease && (lease.epoch !== lease.control.epoch || (lease.controller !== "viewer" && (lease.controller !== lease.control.controller || (!lease.started && lease.revision !== lease.control.revision))))) throw new Error("Browser control changed. Look again; the owner must explicitly resume Perry.");
}
/** One agent step at a time, including its approval wait. Takeover invalidates it immediately. */
export async function withAgentBrowser<T>(scope: string, expected: BrowserIdentity | undefined, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const state = control(scope);
  if (state.controller !== "agent") throw new Error("The owner has paused browser automation. Wait for explicit Resume Perry.");
  if (state.busy) throw new Error("Another browser action is still running. Wait for it to finish.");
  if (expected) checkIdentity(expected, scope);
  state.busy = true;
  state.leases++;
  const epoch = state.epoch;
  let releaseFocus: (() => Promise<void>) | undefined;
  try { return await context.run({ control: state, controller: "agent", revision: state.revision, epoch, started: false, signal }, async () => {
    if (state.source === "chrome") releaseFocus = await retainBrowserFocus();
    return run();
  }); }
  finally {
    try {
      if (signal?.aborted && state.epoch === epoch && state.controller === "agent" && state.current) {
        const current = state.current;
        await withBrowserView(scope, async () => {
          try { await send(current, "Page.stopLoading", {}, AbortSignal.timeout(1_000)); }
          catch {
            // A sent CDP command cannot be unsent. Retire its host before a
            // new action can start, so a delayed stop cannot hit later work.
            if (state.current === current && state.epoch === epoch && state.controller === "agent") {
              closeBrowser();
              state.controller = "owner"; state.private = true;
              state.error = "The browser did not respond to Stop in time. Reopen it before continuing.";
              saveBrowserControl(scope);
            }
          }
        });
      }
    } finally {
      try { await releaseFocus?.(); }
      finally { state.busy = false; state.leases--; retire(state); }
    }
  }
}
export async function withOwnerBrowser<T>(scope: string, run: () => Promise<T>): Promise<T> {
  const state = control(scope);
  if (state.ownerBusy) throw new Error("Another browser action is still running. Wait for it to finish.");
  state.ownerBusy = true;
  state.leases++;
  try { return await context.run({ control: state, controller: "owner", revision: state.revision, epoch: state.epoch, started: true }, run); }
  finally { state.ownerBusy = false; state.leases--; retire(state); }
}
export async function withBrowserView<T>(scope: string, run: () => Promise<T>): Promise<T> {
  const state = control(scope);
  state.leases++;
  try { return await context.run({ control: state, controller: "viewer", revision: state.revision, epoch: state.epoch, started: true }, run); }
  finally { state.leases--; retire(state); }
}
export const browserControl = control;
export function saveBrowserControl(scope?: string) {
  persistControl(control(scope));
}
function persistControl(state: Control) {
  const folder = controlDirectory(state.scope);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(/*turbopackIgnore: true*/ join(folder, "perry-control.json"), JSON.stringify({ controller: state.controller, private: state.private, ...(state.error ? { error: state.error } : {}) }), { mode: 0o600 });
}
export function assertBrowserLease() { checkLease(); }
export function importedSites() {
  try { return Object.keys(z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(join(profileDirectory(control().scope), "perry-imports.json"), "utf8")))); } catch { return []; }
}
export function needsSessionApproval() { return (control().source === "chrome" || importedSites().length > 0) && control().sessionApprovalEpoch !== control().epoch; }
export function approveSessionUse() { checkLease(); control().sessionApprovalEpoch = control().epoch; }

function pageChanged(state: Control) {
  state.revision++;
  if (state.ownerPointer) {
    const tab = state.current;
    void withBrowserView(state.scope, releaseOwnerInput).catch(() => {
      if (state.current === tab) state.error = "Browser input could not be released. Reopen the browser before continuing.";
    });
  }
}
function beginAction() {
  checkLease();
  const lease = context.getStore();
  if (lease) lease.started = true;
}

const IDLE_MS = 10 * 60_000;
const STARTUP_MS = 60_000;
const TEXT_CAP = 12_000;
const ELEMENTS_CAP = 150;

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };
/** A DevTools Protocol event's params: the fields Perry's listeners read. Chrome sends more. */
type CdpEvent = {
  sessionId?: string | null; frameId?: string; reason?: string; data?: string; waitingForDebugger?: boolean; requestId?: string; resourceType?: string; type?: string;
  frame?: { id: string; parentId?: string }; targetInfo?: { targetId: string; type?: string; url?: string; openerId?: string };
  request?: { method: string; url: string }; response?: CdpResponse; redirectResponse?: CdpResponse;
  [field: string]: unknown;
};
type CdpResponse = { url: string; remoteIPAddress?: string; status?: number; mimeType?: string };
type CdpListener = (method: string, params: CdpEvent) => void;
type FrameTree = { frame: { id: string; parentId?: string; url: string }; childFrames?: FrameTree[] };
type RemoteObject = { type?: string; value?: unknown; objectId?: string };
type Evaluated = { result: RemoteObject; exceptionDetails?: unknown };
/** What the DevTools Protocol answers, for the methods whose answers Perry reads; any other method's is unknown. */
type CdpResults = {
  "Page.getFrameTree": { frameTree: FrameTree };
  "Page.createIsolatedWorld": { executionContextId: number };
  "Page.navigate": { frameId: string; errorText?: string };
  "Page.captureScreenshot": { data: string };
  "DOM.getFrameOwner": { backendNodeId: number };
  "DOM.resolveNode": { object: RemoteObject };
  "DOM.describeNode": { node: { backendNodeId: number } };
  "DOM.getContentQuads": { quads?: number[][] };
  "Runtime.evaluate": Evaluated;
  "Runtime.callFunctionOn": Evaluated;
  "Runtime.getProperties": { result: Array<{ name: string; value?: RemoteObject }> };
  "Target.createBrowserContext": { browserContextId: string };
  "Target.createTarget": { targetId: string };
};
type CdpResult<M extends string> = M extends keyof CdpResults ? CdpResults[M] : unknown;
/** A DevTools connection to one tab. */
type Session = { ws: WebSocket; next: number; pending: Map<number, Pending>; listeners: Set<CdpListener>; parent?: Session; sessionId?: string; children?: Map<string, Session> };
type Tab = Session & { targetId: string; child: ChildProcess | null; port: number; idle: ReturnType<typeof setTimeout> | null; visibilityScript?: string; focusHolds?: number; focusPending?: Promise<void> };

/** Kept on globalThis, so every tool call in this server process drives the same browser. */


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

async function prepareTab(tab: Tab, state: Control) {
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
/** Trusted local host helpers. Never exposed as arbitrary CDP or credential tools. */
export function browserViewport() { return control().viewport ?? { width: 1280, height: 900 }; }
export async function resizeBrowser(width: number, height: number) {
  const state = control();
  await releaseOwnerInput();
  for (const tab of state.connections.values()) await send(tab, "Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  state.viewport = { width, height };
  state.revision++;
}
export async function releaseOwnerInput() {
  const state = control(), pointer = state.ownerPointer;
  state.ownerPointer = undefined;
  const tab = pointer && state.connections.get(pointer.tabId);
  if (!pointer || !tab) return;
  await Promise.all(([["left", 1], ["right", 2], ["middle", 4]] as const)
    .filter(([, mask]) => pointer.buttons & mask)
    .map(([button]) => send(tab, "Input.dispatchMouseEvent", { type: "mouseReleased", x: pointer.x, y: pointer.y, button, buttons: 0, clickCount: 0 })));
}
export async function hostCommand(method: string, params: object = {}): Promise<unknown> {
  const current = await tab(), state = control();
  if (state.source === "chrome" && method.startsWith("Target.")) {
    if (method === "Target.closeTarget" && !state.ownedTargets.has(String((params as { targetId?: string }).targetId))) throw new Error("That tab is not part of this chat.");
    const result = await send(state.root!, method, params);
    if (method === "Target.createTarget" && result && typeof result === "object" && "targetId" in result) state.ownedTargets.add(String(result.targetId));
    return result;
  }
  return await send(current, method === "Storage.getCookies" && state.source === "chrome" ? "Network.getCookies" : method, params);
}
/**
 * The open tab's events, for the owner's live view (server/browser-stream.ts):
 * `listener` hears each one and can answer on the same tab. Null when no tab is
 * open; it never opens one. Returns the tab watched and how to stop.
 */
export function hostWatch(listener: CdpListener): { tabId: string; send: (method: string, params?: object) => Promise<unknown>; stop: () => void } | null {
  const current = control().current;
  if (!current) return null;
  current.listeners.add(listener);
  return { tabId: current.targetId, send: (method, params = {}) => send(current, method, params), stop: () => { current.listeners.delete(listener); } };
}

function setBrowserFocus(scope: string, open: Tab, enabled: boolean) {
  const pending = (open.focusPending ?? Promise.resolve()).catch(() => {}).then(() => withBrowserView(scope, async () => {
    await send(open, "Emulation.setFocusEmulationEnabled", { enabled }, AbortSignal.timeout(1_000));
  }));
  open.focusPending = pending;
  void pending.finally(() => { if (open.focusPending === pending) open.focusPending = undefined; }).catch(() => {});
  return pending;
}

/** Agent work and the screencast share one tab's focus without stealing native focus. */
export async function retainBrowserFocus(): Promise<() => Promise<void>> {
  const open = await tab(), scope = control().scope, signal = context.getStore()?.signal;
  open.focusHolds = (open.focusHolds ?? 0) + 1;
  const release = async () => {
    if (!open.focusHolds || --open.focusHolds) return;
    try { await setBrowserFocus(scope, open, false); }
    catch {
      const state = control(scope);
      if (state.connections.get(open.targetId) !== open) return;
      await withBrowserView(scope, async () => closeBrowser());
      state.controller = "owner"; state.private = true; state.error = "Chrome focus cleanup failed. Reconnect the browser before continuing.";
      saveBrowserControl(scope);
    }
  };
  let abort: () => void = () => {};
  try {
    signal?.throwIfAborted();
    const enabled = open.focusHolds === 1 ? setBrowserFocus(scope, open, true) : open.focusPending;
    if (signal) await Promise.race([enabled, new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    })]);
    else await enabled;
    signal?.throwIfAborted();
  } catch (error) { await release(); throw error; }
  finally { signal?.removeEventListener("abort", abort); }
  let released = false;
  return async () => { if (!released) { released = true; await release(); } };
}
export async function hostTargets() {
  const current = await tab();
  if (control().source === "chrome") {
    const result = z.object({ targetInfos: z.array(z.object({ targetId: z.string(), type: z.string(), title: z.string(), url: z.string() })) }).parse(await send(control().root!, "Target.getTargets"));
    const state = control(), root = state.root!;
    for (const id of state.ownedTargets) if (!result.targetInfos.some(target => target.targetId === id)) forgetChromeTarget(state, root, id);
    return result.targetInfos.filter(target => target.type === "page" && state.ownedTargets.has(target.targetId)).map(target => ({ ...target, id: target.targetId, webSocketDebuggerUrl: undefined }));
  }
  const targets = z.array(z.object({ id: z.string(), type: z.string(), title: z.string(), url: z.string(), webSocketDebuggerUrl: z.string().optional() })).parse(await (await fetch(`http://127.0.0.1:${current.port}/json/list`, { signal: AbortSignal.timeout(3000) })).json()).filter((target) => target.type === "page");
  const state = control();
  for (const [id, open] of state.connections) {
    if (targets.some(target => target.id === id)) continue;
    if (open.idle) clearTimeout(open.idle);
    open.ws.close();
    state.connections.delete(id);
  }
  // Desktop tabs can be opened and selected outside the dashboard. Observe
  // their native visibility so the stream and agent follow the owner's tab.
  if (state.nativeWindow) for (const target of targets) {
    if (state.connections.has(target.id) || !target.webSocketDebuggerUrl) continue;
    const open: Tab = Object.assign(await connect(target.webSocketDebuggerUrl), { targetId: target.id, child: current.child, port: current.port, idle: null });
    state.connections.set(target.id, open);
    try { await prepareTab(open, state); }
    catch (error) { open.ws.close(); state.connections.delete(target.id); throw error; }
  }
  return targets;
}
export async function selectHostTab(id: string) {
  const state = control();
  const target = (await hostTargets()).find((target) => target.id === id);
  if (!target || (control().source !== "chrome" && !target.webSocketDebuggerUrl)) throw new Error("That tab closed. Refresh the browser view.");
  let current = state.connections.get(id);
  if (!current) {
    const base = await tab();
    if (state.source === "chrome") current = await attachChromeTab(state, id, base.port);
    else {
      current = Object.assign(await connect(target.webSocketDebuggerUrl!), { targetId: id, child: base.child, port: base.port, idle: null });
      await prepareTab(current, state);
    }
    state.connections.set(id, current);
  }
  if (state.current?.idle) clearTimeout(state.current.idle);
  state.current = current;
  await send(current, "Page.bringToFront");
}

async function connect(url: string, chrome = false): Promise<Session> {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.close(); reject(new Error(chrome ? "Chrome connection timed out. Allow the connection in Chrome, then retry." : "The browser connection timed out. Refresh the view.")); }, 30_000);
    ws.addEventListener("open", () => { clearTimeout(timer); resolve(undefined); }, { once: true });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error(chrome ? "Chrome connection failed. Check remote debugging and allow the connection in Chrome, then retry." : "The browser connection failed. Refresh the view.")); }, { once: true });
    ws.addEventListener("close", () => { clearTimeout(timer); reject(new Error(chrome ? "Chrome declined or closed the connection." : "The browser connection closed.")); }, { once: true });
  });
  const session: Session = { ws, next: 0, pending: new Map(), listeners: new Set() };
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; sessionId?: string; result?: unknown; error?: { message: string }; method?: string; params?: CdpEvent };
    if (message.id !== undefined) {
      const waiting = session.pending.get(message.id);
      session.pending.delete(message.id);
      if (message.error) waiting?.reject(new Error("Browser command failed. Refresh the page or sign in manually."));
      else waiting?.resolve(message.result);
    } else if (message.method) {
      for (const listener of (message.sessionId ? session.children?.get(message.sessionId)?.listeners ?? [] : session.listeners)) listener(message.method, message.params ?? {});
    }
  });
  ws.addEventListener("close", () => { for (const waiting of session.pending.values()) waiting.reject(new Error("Perry's browser closed.")); });
  return session;
}

function send<M extends string>(tab: Session, command: M, params: object = {}, signal = context.getStore()?.signal, onSent?: () => void): Promise<CdpResult<M>> {
  const method: string = command === "Storage.getCookies" && control().source === "chrome" ? "Network.getCookies" : command;
  return new Promise((resolve, reject) => {
    try { checkLease(); signal?.throwIfAborted(); } catch (error) { reject(error); return; }
    const transport = tab.parent ?? tab;
    if (transport.ws.readyState !== WebSocket.OPEN) { reject(new Error("Perry's browser closed.")); return; }
    const id = ++transport.next;
    const finish = (error?: unknown, value?: unknown) => {
      transport.pending.delete(id);
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      // Chrome answers each method with its documented shape (CdpResults).
      if (error) reject(error); else resolve(value as CdpResult<M>);
    };
    const abort = () => finish(signal?.reason ?? new Error("Browser action cancelled."));
    const timer = setTimeout(() => finish(new Error("Browser command timed out. Refresh the view.")), 30_000);
    transport.pending.set(id, { resolve: value => finish(undefined, value), reject: error => finish(error) });
    signal?.addEventListener("abort", abort, { once: true });
    try { transport.ws.send(JSON.stringify({ id, method, params, ...(tab.sessionId ? { sessionId: tab.sessionId } : {}) })); onSent?.(); }
    catch (error) { finish(error); }
  });
}

async function tab(): Promise<Tab> {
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

async function attachChromeTab(state: Control, targetId: string, port: number): Promise<Tab> {
  const root = state.root!;
  const attached = z.object({ sessionId: z.string() }).parse(await send(root, "Target.attachToTarget", { targetId, flatten: true }));
  const tab: Tab = { ws: root.ws, parent: root, sessionId: attached.sessionId, next: 0, pending: root.pending, listeners: new Set(), targetId, child: null, port, idle: null };
  (root.children ??= new Map()).set(attached.sessionId, tab);
  state.connections.set(targetId, tab);
  await prepareTab(tab, state);
  return tab;
}

async function disconnectChromeTab(scope: string, root: Session, open: Tab) {
  const signal = AbortSignal.timeout(2_000);
  open.focusHolds = 0;
  await Promise.allSettled([
    send(open, "Page.stopScreencast", {}, signal),
    setBrowserFocus(scope, open, false),
    send(open, "Emulation.clearDeviceMetricsOverride", {}, signal),
    send(open, "Page.setInterceptFileChooserDialog", { enabled: false }, signal),
    send(open, "Runtime.evaluate", { expression: 'if (window.__perryVisibleTabListener) document.removeEventListener("visibilitychange", window.__perryVisibleTabListener); delete window.__perryVisibleTabListener; delete window.__perryVisibleTab;' }, signal),
    send(open, "Runtime.removeBinding", { name: "__perryVisibleTab" }, signal),
    ...(open.visibilityScript ? [send(open, "Page.removeScriptToEvaluateOnNewDocument", { identifier: open.visibilityScript }, signal)] : []),
  ]);
  for (const listener of open.listeners) listener("Target.detachedFromTarget", { sessionId: open.sessionId, targetId: open.targetId });
  await withBrowserView(scope, () => send(root, "Target.detachFromTarget", { sessionId: open.sessionId }, signal)).catch(() => {});
  if (open.sessionId) root.children?.delete(open.sessionId);
  open.listeners.clear();
}

function forgetChromeTarget(state: Control, root: Session, targetId: string) {
  if (state.root !== root) return;
  const open = state.connections.get(targetId);
  state.ownedTargets.delete(targetId);
  if (!open) return;
  if (open.idle) clearTimeout(open.idle);
  open.focusHolds = 0;
  for (const listener of open.listeners) listener("Target.detachedFromTarget", { sessionId: open.sessionId, targetId });
  if (open.sessionId) root.children?.delete(open.sessionId);
  open.listeners.clear();
  state.connections.delete(targetId);
  if (state.current !== open) return;
  state.current = state.connections.values().next().value ?? null;
  state.controller = "owner"; state.private = true; state.loading = false; state.epoch++; state.revision++;
  if (state.current) state.promise = Promise.resolve(state.current);
  else if (state.ownedTargets.size) {
    const epoch = state.epoch;
    const pending = withBrowserView(state.scope, async () => {
      const targetId = state.ownedTargets.values().next().value!;
      const next = await attachChromeTab(state, targetId, open.port);
      if (state.root !== root || state.epoch !== epoch) throw new Error("Browser control changed. Connect Chrome again.");
      state.current = next;
      return next;
    }).catch(() => {
      if (state.root === root && state.epoch === epoch) void withBrowserView(state.scope, async () => closeBrowser());
      throw new Error("Chrome tab closed. Connect Chrome again.");
    });
    pending.catch(() => {});
    state.promise = pending;
  } else void withBrowserView(state.scope, async () => closeBrowser());
}

/** Chrome 144+ publishes this endpoint only after the owner enables its native bridge. */
export async function connectChrome(): Promise<void> {
  const state = control();
  if (state.current || state.promise) throw new Error("Disconnect the current browser before connecting Chrome.");
  const folder = process.env.PERRY_CHROME_USER_DATA_DIR ?? (process.platform === "win32"
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Google", "Chrome", "User Data")
    : process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "Google", "Chrome") : join(homedir(), ".config", "google-chrome"));
  let port: number, endpoint: string;
  try {
    const lines = readFileSync(join(folder, "DevToolsActivePort"), "utf8").trim().split(/\r?\n/);
    port = z.coerce.number().int().min(1).max(65535).parse(lines[0]);
    endpoint = z.string().regex(/^\/devtools\/browser\/[a-zA-Z0-9-]+$/).parse(lines[1]);
  } catch { throw new Error("Enable remote debugging in chrome://inspect/#remote-debugging, then connect Chrome."); }
  const epoch = state.epoch;
  state.promise = (async () => {
    const root = await connect(`ws://127.0.0.1:${port}${endpoint}`, true);
    let created: string | undefined;
    try {
      if (state.epoch !== epoch) throw new Error("Browser control changed. Connect Chrome again.");
      const version = z.object({ product: z.string() }).parse(await send(root, "Browser.getVersion"));
      if (Number(/(?:Chrome|Chromium)\/(\d+)/.exec(version.product)?.[1] ?? 0) < 144) throw new Error("Update Chrome to version 144 or newer.");
      const target = z.object({ targetId: z.string() }).parse(await send(root, "Target.createTarget", { url: "about:blank", background: true }));
      created = target.targetId;
      if (state.epoch !== epoch) throw new Error("Browser control changed. Connect Chrome again.");
      state.root = root; state.source = "chrome"; state.nativeWindow = true; state.id = randomUUID(); state.ownedTargets.add(created);
      root.listeners.add((method, params) => {
        if (state.root !== root) return;
        if (method === "Target.targetCreated" && params.targetInfo?.openerId && state.ownedTargets.has(params.targetInfo.openerId)) state.ownedTargets.add(params.targetInfo.targetId);
        if (method === "Target.targetDestroyed") forgetChromeTarget(state, root, String(params.targetId));
        if (method === "Target.detachedFromTarget") {
          const target = [...state.connections.values()].find(open => open.sessionId === params.sessionId);
          if (target) forgetChromeTarget(state, root, target.targetId);
        }
      });
      await send(root, "Target.setDiscoverTargets", { discover: true });
      const tab = await attachChromeTab(state, created, port);
      state.current = tab; state.error = null;
      root.ws.addEventListener("close", () => {
        if (state.root !== root) return;
        for (const open of state.connections.values()) { if (open.idle) clearTimeout(open.idle); open.focusHolds = 0; }
        root.children?.clear();
        state.promise = null; state.current = null; state.root = null; state.connections.clear(); state.ownedTargets.clear(); state.epoch++; state.revision++; state.controller = "owner"; state.error = "Chrome disconnected. Connect again.";
        state.nativeWindow = undefined;
      });
      return tab;
    } catch (error) {
      if (created) await send(root, "Target.closeTarget", { targetId: created }).catch(() => {});
      root.ws.close();
      if (state.root === root) { state.root = null; state.connections.clear(); state.ownedTargets.clear(); state.source = "perry"; state.nativeWindow = undefined; }
      throw error;
    }
  })().catch(error => { if (state.epoch === epoch) state.promise = null; throw error; });
  await state.promise;
}

async function evaluate<T>(open: Session, expression: string): Promise<T> {
  const result = await send(open, "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error("Browser page evaluation failed. Refresh the page.");
  return result.result.value as T;
}

/** Observe loads and asynchronous page requests before dispatching the action. */
async function settle<T>(open: Tab, action: () => Promise<T>, maxMs = 15_000): Promise<T> {
  const signal = context.getStore()?.signal;
  signal?.throwIfAborted();
  const tree = z.object({ frameTree: z.object({ frame: z.object({ id: z.string() }) }) }).parse(await send(open, "Page.getFrameTree"));
  const mainFrameId = tree.frameTree.frame.id;
  let loading = false, actionLoading = false, acted = false, lifecycle = 0;
  let navigated = false, navigationScope = false, actionFinishedAt = 0;
  let actionFrame: { sessionId?: string | null; frameId?: string; ancestors?: string[] } | undefined;
  const relevant = (frameId?: string) => !actionFrame || navigationScope || frameId === mainFrameId || frameId === actionFrame.frameId || Boolean(frameId && actionFrame.ancestors?.includes(frameId));
  const requests = new Map<string, { sessionId?: string | null; frameId?: string }>();
  const unobservedFrames = new Set<string>();
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let finish: () => void = () => {};
  let fail: (reason: unknown) => void = () => {};
  const arm = () => {
    clearTimeout(quiet);
    if (acted && !loading && !actionLoading && !requests.size) quiet = setTimeout(finish, navigated ? 500 : Math.max(500, actionFinishedAt + 900 - Date.now()));
  };
  const listener = (method: string, params: { frameId?: string; targetId?: string; sessionId?: string | null; ancestors?: string[]; reason?: string; type?: string; requestId?: string; response?: { mimeType?: string } }) => {
    switch (method) {
      case "Page.frameStartedLoading":
        if (params.frameId === mainFrameId) { loading = true; navigationScope = true; lifecycle++; }
        else if (params.frameId === actionFrame?.frameId) actionLoading = true;
        else return;
        navigated = true; break;
      case "Page.frameStoppedLoading":
        if (params.frameId === mainFrameId) { loading = false; lifecycle++; }
        else if (params.frameId === actionFrame?.frameId) actionLoading = false;
        else return;
        break;
      case "Page.loadEventFired": loading = false; lifecycle++; break;
      case "Target.detachedFromTarget":
        if (params.targetId === open.targetId || (open.sessionId && params.sessionId === open.sessionId)) fail(new Error("The browser tab closed. Open a tab before continuing."));
        return;
      case "Perry.frameAction":
        actionFrame = params;
        for (const [id, request] of requests) if (!relevant(request.frameId)) requests.delete(id);
        break;
      case "Perry.frameUnobserved":
        if (!params.frameId) return;
        if (unobservedFrames.size < 256) unobservedFrames.add(params.frameId);
        for (const [id, request] of requests) if (request.frameId === params.frameId) requests.delete(id);
        break;
      case "Perry.frameObserved":
        if (params.frameId) unobservedFrames.delete(params.frameId);
        return;
      case "Perry.frameDetached":
        if (params.reason === "swap") return;
        if (params.frameId ? params.frameId === actionFrame?.frameId || actionFrame?.ancestors?.includes(params.frameId) : params.sessionId && params.sessionId === actionFrame?.sessionId) fail(new Error("The embedded page closed. Look again before continuing."));
        for (const [id, request] of requests) if (params.frameId ? request.frameId === params.frameId : params.sessionId && request.sessionId === params.sessionId) requests.delete(id);
        break;
      case "Network.requestWillBeSent":
        if (!params.requestId || (params.frameId && unobservedFrames.has(params.frameId)) || !["Document", "Script", "XHR", "Fetch"].includes(params.type ?? "") || (!requests.has(params.requestId) && (!relevant(params.frameId) || requests.size >= 256))) return;
        requests.set(params.requestId, { sessionId: params.sessionId ?? open.sessionId, frameId: params.frameId && relevant(params.frameId) ? params.frameId : requests.get(params.requestId)?.frameId }); break;
      case "Network.responseReceived":
        if (params.response?.mimeType !== "text/event-stream" || !params.requestId || !requests.delete(params.requestId)) return;
        break;
      case "Network.loadingFinished": case "Network.loadingFailed":
        if (!params.requestId || !requests.delete(params.requestId)) return;
        break;
      default: return;
    }
    arm();
  };
  const closed = () => fail(new Error("Perry's browser closed."));
  const abort = () => fail(signal?.reason);
  const waiting = new Promise<void>((resolve, reject) => {
    finish = resolve; fail = reject;
    open.listeners.add(listener);
    open.ws.addEventListener("close", closed, { once: true });
    signal?.addEventListener("abort", abort, { once: true });
    deadline = setTimeout(resolve, maxMs);
  });
  // Action/transport failures can arrive before the waiter is awaited.
  void waiting.catch(() => {});
  try {
    const beforeProbe = lifecycle;
    const initiallyLoading = await evaluate<boolean>(open, 'document.readyState !== "complete"');
    if (lifecycle === beforeProbe) loading = initiallyLoading;
    const result = await action();
    acted = true;
    actionFinishedAt = Date.now();
    arm();
    await waiting;
    signal?.throwIfAborted();
    return result;
  } finally {
    open.listeners.delete(listener);
    open.ws.removeEventListener("close", closed);
    signal?.removeEventListener("abort", abort);
    clearTimeout(quiet); clearTimeout(deadline); requests.clear(); unobservedFrames.clear();
  }
}

export type Element = { ref: number; kind: string; label: string; href?: string; frameId?: string };
export type Snapshot = { source?: "perry" | "chrome"; url: string; urlTruncated?: boolean; title: string; text: string; elements: Element[]; frames?: Array<{ id: string; url: string; urlTruncated?: boolean; available: boolean }>; omittedFrames?: number; identity?: BrowserIdentity; verification?: BrowserVerification | null };

const BROWSER_ROOTS = `
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}); };
  const roots = [document];
  for (let index = 0; index < roots.length && roots.length < 100; index++) for (const el of roots[index].querySelectorAll('*')) if (el.shadowRoot && roots.length < 100) roots.push(el.shadowRoot);
  const queryAll = selector => roots.flatMap(root => [...root.querySelectorAll(selector)]);
  const pageText = [document.body?.innerText || '', ...roots.slice(1).map(root => [...root.children].filter(el => visible(el) && !['STYLE', 'SCRIPT'].includes(el.tagName)).map(el => el.innerText || '').join('\\n'))].join('\\n');
`;

const VERIFICATION = `(() => {
  ${BROWSER_ROOTS}
  const text = pageText.slice(0, 20000);
  const tokens = queryAll('input[name="cf-turnstile-response"], textarea[name="g-recaptcha-response"], input[name="h-captcha-response"]');
  const visibleCloudflare = queryAll('iframe').some(el => { try { return new URL(el.src).hostname === 'challenges.cloudflare.com' && visible(el); } catch { return false; } }) || queryAll('.cf-turnstile').some(visible);
  const cloudflare = visibleCloudflare || tokens.some(el => el.name === 'cf-turnstile-response');
  const retry = queryAll('button, [role="button"], a').some(el => visible(el) && /retry (?:the )?(?:browser|security|verification) check/i.test(el.innerText || el.getAttribute('aria-label') || ''));
  const failed = /(?:couldn.t|could not|can.t|cannot|unable to|failed to) (?:finish )?(?:checking|verify) (?:your|the) browser|browser (?:verification|check) (?:has )?failed/i.test(text);
  if (failed && (retry || cloudflare)) return { state: 'failed', provider: cloudflare ? 'Cloudflare' : 'website', message: "The site's browser verification failed. Keep this page open and use Pause & take over to finish the check, then Resume Perry." };
  if (tokens.some(el => el.value.trim())) return null;
  const fullPage = /^(?:just a moment|attention required|security check|one more step)/i.test(document.title) && /verify (?:that )?you are (?:a )?human|checking your browser|enable javascript and cookies/i.test(text);
  if (!visibleCloudflare && !fullPage) return null;
  const required = /verify (?:that )?you are (?:a )?human/i.test(text);
  return { state: required ? 'required' : 'checking', provider: cloudflare ? 'Cloudflare' : 'website', message: required ? 'The site needs browser verification. Use Pause & take over to complete it, then Resume Perry.' : 'The site is checking this browser. If the check does not finish, use Pause & take over, then Resume Perry.' };
})()`;

type Frame = { id: string; parentId?: string; url: string; session: Session; contextId: number | null };
type FrameRef = { frame: Frame & { contextId: number }; backendNodeId: number; url: string };
type FrameController = {
  ready: Promise<void>; refs: Map<number, FrameRef>; secrets: Set<string>;
  children: Map<string, { session: Session; parent: Session; frameId?: string }>;
  swaps: Set<string>;
  unobserved: Map<string, { url: string; parentId?: string }>; failure?: Error;
  pending: Set<Promise<void>>; stopped: boolean; stop: () => Promise<void>;
};
const frameState = globalThis as typeof globalThis & {
  __perryBrowserFrameControllers?: WeakMap<Tab, FrameController>;
  __perryBrowserFrameSignals?: WeakMap<Session, AbortController>;
};
const frameControllers = frameState.__perryBrowserFrameControllers ??= new WeakMap<Tab, FrameController>();
const frameSignals = frameState.__perryBrowserFrameSignals ??= new WeakMap<Session, AbortController>();
const FRAME_LIMIT = 32;
const FRAME_METADATA_LIMIT = 64;

function frameCommand<M extends string>(session: Session, method: M, params: object = {}, onSent?: () => void): Promise<CdpResult<M>> {
  const lifetime = frameSignals.get(session)?.signal, signal = context.getStore()?.signal;
  return send(session, method, params, lifetime && signal ? AbortSignal.any([lifetime, signal]) : lifetime ?? signal, onSent);
}

async function frameController(current: Tab): Promise<FrameController> {
  const existing = frameControllers.get(current);
  if (existing) {
    if (existing.stopped) { await existing.stop(); return frameController(current); }
    await existing.ready; return existing;
  }
  const state = control(), transport = current.parent ?? current;
  const watches = new Map<Session, CdpListener>();
  const paused = new Set<Session>();
  const resume = async (session: Session) => {
    if (!paused.delete(session)) return;
    await withBrowserView(state.scope, () => send(session, "Runtime.runIfWaitingForDebugger", {}, AbortSignal.timeout(1000))).catch(() => {});
  };
  const detach = async (id: string, session: Session) => {
    await resume(session);
    await withBrowserView(state.scope, () => send(transport, "Target.detachFromTarget", { sessionId: id }, AbortSignal.timeout(1000))).catch(() => {});
  };
  const controller: FrameController = { ready: Promise.resolve(), refs: new Map(), secrets: new Set(), children: new Map(), swaps: new Set(), unobserved: new Map(), pending: new Set(), stopped: false, stop: async () => {} };
  frameControllers.set(current, controller);
  const unobserved = (frameId: string, url: string, parentId?: string) => {
    if (controller.unobserved.size >= 256) controller.unobserved.delete(controller.unobserved.keys().next().value!);
    controller.unobserved.set(frameId, { url, parentId });
    for (const listener of current.listeners) listener("Perry.frameUnobserved", { frameId });
  };
  const changed = () => { controller.refs.clear(); if (state.current === current) pageChanged(state); };
  const remove = (id: string, transition = false) => {
    const child = controller.children.get(id);
    if (!child) return;
    void resume(child.session);
    if (transition && child.frameId && controller.swaps.size < FRAME_LIMIT) controller.swaps.add(child.frameId);
    if (!transition && (!child.frameId || !controller.swaps.has(child.frameId))) for (const notify of current.listeners) notify("Perry.frameDetached", { sessionId: id, frameId: child.frameId });
    for (const [nestedId, nested] of controller.children) if (nested.parent === child.session) remove(nestedId, transition);
    const listener = watches.get(child.session);
    if (listener) child.session.listeners.delete(listener);
    frameSignals.get(child.session)?.abort(new Error("The embedded page closed. Look again before acting."));
    frameSignals.delete(child.session);
    watches.delete(child.session); controller.children.delete(id);
    if (transport.children?.get(id) === child.session) transport.children.delete(id);
    changed();
  };
  const watch = (session: Session) => {
    frameSignals.set(session, new AbortController());
    const listener: CdpListener = (method, params) => {
      if (session !== current && ["Network.requestWillBeSent", "Network.responseReceived", "Network.loadingFinished", "Network.loadingFailed", "Page.frameStartedLoading", "Page.frameStoppedLoading"].includes(method)) {
        for (const notify of current.listeners) notify(method, { ...params, sessionId: session.sessionId });
      }
      if (method === "Page.frameNavigated" || method === "Page.frameDetached" || method === "Page.navigatedWithinDocument" || method === "Runtime.executionContextsCleared") changed();
      if (method === "Page.frameNavigated" && session === current && !params.frame?.parentId) controller.unobserved.clear();
      if (method === "Page.frameDetached") {
        if (params.reason === "swap") { if (controller.swaps.size < FRAME_LIMIT) controller.swaps.add(String(params.frameId)); }
        else {
          controller.swaps.delete(String(params.frameId));
          controller.unobserved.delete(String(params.frameId));
          for (const notify of current.listeners) notify("Perry.frameDetached", { sessionId: session.sessionId ?? null, frameId: String(params.frameId) });
        }
      }
      if (method === "Target.detachedFromTarget") {
        if (session === transport && params.sessionId === current.sessionId) controller.stop();
        else if (params.sessionId === current.sessionId) controller.stop();
        else remove(String(params.sessionId), true);
      }
      if (method !== "Target.attachedToTarget" || params.targetInfo?.type !== "iframe") return;
      const id = String(params.sessionId);
      const child: Session = { ws: transport.ws, parent: transport, sessionId: id, next: 0, pending: transport.pending, listeners: new Set() };
      if (params.waitingForDebugger) paused.add(child);
      if (controller.stopped || controller.children.size >= FRAME_LIMIT) {
        const skipped = withBrowserView(state.scope, async () => {
          try {
            const tree = await send(child, "Page.getFrameTree", {}, AbortSignal.timeout(1000));
            if (!controller.stopped) unobserved(String(tree.frameTree.frame.id), String(tree.frameTree.frame.url), tree.frameTree.frame.parentId);
          } catch {
            if (!controller.stopped) controller.failure = new Error("An embedded page changed before it could be inspected. Look again or use the Browser panel.");
          } finally { await detach(id, child); }
        }).finally(() => controller.pending.delete(skipped));
        controller.pending.add(skipped);
        return;
      }
      controller.children.set(id, { session: child, parent: session });
      (transport.children ??= new Map()).set(id, child);
      watch(child);
      const pending = withBrowserView(state.scope, () => prepare(child)).catch(async () => {
        const frameId = controller.children.get(id)?.frameId;
        if (frameId) unobserved(frameId, String(params.targetInfo?.url));
        else if (!controller.stopped) controller.failure = new Error("An embedded page could not be prepared. Look again or use the Browser panel.");
        await detach(id, child); remove(id);
      }).finally(() => controller.pending.delete(pending));
      controller.pending.add(pending);
    };
    watches.set(session, listener); session.listeners.add(listener);
  };
  const prepare = async (session: Session) => {
    try {
      const tracked = session.sessionId ? controller.children.get(session.sessionId) : undefined;
      if (tracked) {
        const tree = await frameCommand(session, "Page.getFrameTree");
        tracked.frameId = String(tree.frameTree.frame.id);
        controller.unobserved.delete(tracked.frameId);
        for (const listener of current.listeners) listener("Perry.frameObserved", { frameId: tracked.frameId });
      }
      await frameCommand(session, "Network.enable");
      await frameCommand(session, "Page.enable");
      await frameCommand(session, "Runtime.enable");
      await frameCommand(session, "DOM.enable");
      await frameCommand(session, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "iframe", exclude: false }, { exclude: true }] });
    } finally { await resume(session); }
  };
  const rootListener: CdpListener = (method, params) => { if (method === "Target.detachedFromTarget" && params.sessionId === current.sessionId) controller.stop(); };
  let stopping: Promise<void> | undefined;
  controller.stop = () => {
    if (stopping) return stopping;
    controller.stopped = true; controller.refs.clear(); controller.secrets.clear(); controller.swaps.clear(); controller.unobserved.clear(); controller.failure = undefined;
    for (const session of watches.keys()) frameSignals.get(session)?.abort(new Error("The browser page disconnected."));
    stopping = (async () => {
      // Keep the attachment listener until Chrome acknowledges disabling the
      // paused-child policy. A replacement adapter waits for this shutdown.
      await withBrowserView(state.scope, () => send(current, "Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }, AbortSignal.timeout(1000))).catch(() => {});
      await Promise.all([...controller.children].map(([id, child]) => detach(id, child.session)));
      await Promise.all([...paused].map(resume));
      while (controller.pending.size) await Promise.all([...controller.pending]);
      for (const [session, listener] of watches) {
        session.listeners.delete(listener); frameSignals.delete(session);
      }
      watches.clear();
      for (const [id, child] of controller.children) if (transport.children?.get(id) === child.session) transport.children.delete(id);
      controller.children.clear(); controller.pending.clear();
      transport.listeners.delete(rootListener);
      current.ws.removeEventListener("close", controller.stop);
      if (frameControllers.get(current) === controller) frameControllers.delete(current);
    })();
    return stopping;
  };
  watch(current);
  if (current.parent) transport.listeners.add(rootListener);
  current.ws.addEventListener("close", controller.stop, { once: true });
  controller.ready = prepare(current).catch(async error => { await controller.stop(); throw error; });
  await controller.ready;
  return controller;
}

function readableFrame(frame: Frame): frame is Frame & { contextId: number } { return frame.contextId !== null; }

async function frames(current: Tab): Promise<{ frames: Frame[]; omitted: number }> {
  const controller = await frameController(current);
  while (controller.pending.size) await Promise.all([...controller.pending]);
  if (controller.failure) { const error = controller.failure; controller.failure = undefined; throw error; }
  const found = new Map<string, { id: string; parentId?: string; url: string; session: Session }>();
  const visit = (tree: FrameTree, session: Session) => {
    const frame = tree.frame, previous = found.get(String(frame.id));
    found.set(String(frame.id), { id: String(frame.id), parentId: frame.parentId ?? previous?.parentId, url: String(frame.url), session });
    for (const child of tree.childFrames ?? []) visit(child, session);
  };
  for (const session of [current, ...[...controller.children.values()].map(child => child.session)]) {
    const tree = await frameCommand(session, "Page.getFrameTree");
    const tracked = session.sessionId ? controller.children.get(session.sessionId) : undefined;
    if (tracked) tracked.frameId = String(tree.frameTree.frame.id);
    visit(tree.frameTree, session);
  }
  for (const [id, metadata] of controller.unobserved) if (!found.has(id)) found.set(id, { id, ...metadata, session: current });
  const result: Frame[] = [];
  let worlds = 0;
  for (const frame of [...found.values()].slice(0, FRAME_METADATA_LIMIT)) {
    if (frame.parentId) {
      const parent = result.find(item => item.id === frame.parentId);
      if (!parent) continue;
      if (!readableFrame(parent)) { result.push({ ...frame, contextId: null }); continue; }
      const owner = await frameCommand(parent.session, "DOM.getFrameOwner", { frameId: frame.id });
      const resolved = await frameCommand(parent.session, "DOM.resolveNode", { backendNodeId: owner.backendNodeId, executionContextId: parent.contextId });
      const objectId = String(resolved.object.objectId);
      try {
        const visible = await frameCommand(parent.session, "Runtime.callFunctionOn", { objectId, functionDeclaration: "function() { const r=this.getBoundingClientRect(); return this.isConnected && r.width>0 && r.height>0 && this.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}); }", returnByValue: true });
        if (!visible.result.value) continue;
      } finally { await releaseFrameObjects(parent.session, { objectId }); }
    }
    if (controller.unobserved.has(frame.id) || worlds >= FRAME_LIMIT) { result.push({ ...frame, contextId: null }); continue; }
    const world = await frameCommand(frame.session, "Page.createIsolatedWorld", { frameId: frame.id, worldName: "perry-observation" });
    worlds++;
    result.push({ ...frame, contextId: Number(world.executionContextId) });
  }
  return { frames: result, omitted: Math.max(0, found.size - FRAME_METADATA_LIMIT) };
}

async function frameEvaluate<T>(frame: Frame, expression: string, byValue = true, objectGroup?: string): Promise<T> {
  if (!readableFrame(frame)) throw new Error("That embedded page is unavailable. Look again or use the Browser panel.");
  const result = await frameCommand(frame.session, "Runtime.evaluate", { expression, contextId: frame.contextId, awaitPromise: true, returnByValue: byValue, ...(objectGroup ? { objectGroup } : {}) });
  if (result.exceptionDetails) throw new Error("The embedded page changed. Look again before acting.");
  return (byValue ? result.result.value : result.result) as T;
}

async function releaseFrameObjects(session: Session, params: { objectId: string } | { objectGroup: string }) {
  await withBrowserView(control().scope, () => send(session, "objectId" in params ? "Runtime.releaseObject" : "Runtime.releaseObjectGroup", params, AbortSignal.timeout(1000))).catch(() => {});
}

function browserRedactor(values: string[]) {
  const secrets = [...new Set(values.flatMap(value => [value, value.trim().replace(/\s+/g, " ")]))].filter(Boolean).sort((left, right) => right.length - left.length);
  const pattern = secrets.length ? new RegExp(`(?=(${secrets.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}))`, "g") : null;
  // Look ahead far enough to match a credential crossing the source boundary.
  // Earlier replacements must not pull that extra raw tail into the output.
  const lookahead = secrets.reduce((maximum, value) => Math.max(maximum, value.length - 1), 0);
  const scrub = (value: string, sourceLimit = value.length) => {
    let output = "", from = 0;
    if (pattern) for (const match of value.matchAll(pattern)) {
      if (match.index >= sourceLimit) break;
      const end = match.index + match[1].length;
      if (match.index < from) { from = Math.max(from, end); continue; }
      output += value.slice(from, match.index) + "[browser credential]";
      from = end;
    }
    return output + value.slice(from, Math.max(from, sourceLimit));
  };
  return { scrub, lookahead };
}

async function browserCookieValues(current: Tab, observed: Frame[]): Promise<string[]> {
  const parse = (value: unknown) => z.object({ cookies: z.array(z.object({ value: z.string() })) }).parse(value).cookies.map(cookie => cookie.value);
  if (control().source !== "chrome") return parse(await frameCommand(current, "Storage.getCookies"));
  const urls = new Map<Session, Set<string>>();
  for (const frame of observed) if (/^https?:\/\//i.test(frame.url)) {
    const group = urls.get(frame.session) ?? new Set<string>();
    group.add(frame.url); urls.set(frame.session, group);
  }
  return (await Promise.all([...urls].map(async ([session, addresses]) => parse(await frameCommand(session, "Network.getCookies", { urls: [...addresses] }))))).flat();
}

class ElementActionError extends Error {}

async function frameElement<T>(current: Tab, ref: number, body: string, args: unknown[] = [], onSent?: () => void): Promise<T> {
  const controller = await frameController(current), target = controller.refs.get(ref);
  if (!target) throw new Error(`There is no element ${ref} on this page any more; look again for current numbers.`);
  const resolved = await frameCommand(target.frame.session, "DOM.resolveNode", { backendNodeId: target.backendNodeId, executionContextId: target.frame.contextId });
  const objectId = String(resolved.object.objectId);
  try {
    if (controller.refs.get(ref) !== target) throw new Error("The element's page changed. Look again before acting.");
    const result = await frameCommand(target.frame.session, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: `function(expected, ...args) { const el = this; if (!el.isConnected || el.ownerDocument.location.href !== expected || !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) throw new Error('The element document changed'); ${body} }`,
      arguments: [{ value: target.url }, ...args.map(value => ({ value }))], returnByValue: true, awaitPromise: true,
    }, onSent);
    if (result.exceptionDetails) throw new ElementActionError("The element or its embedded page changed. Look again before acting.");
    checkLease();
    return result.result.value as T;
  } finally { await releaseFrameObjects(target.frame.session, { objectId }); }
}

export async function verification(ref?: number): Promise<BrowserVerification | null> {
  const current = await tab(), state = control();
  const { frames: observed } = await frames(current), revision = state.revision;
  const target = ref === undefined ? undefined : (await frameController(current)).refs.get(ref);
  if (ref !== undefined && (!target || !observed.some(frame => frame.id === target.frame.id && readableFrame(frame)))) throw new Error("The element's page changed. Look again before acting.");
  const ancestors = new Set<string>();
  let frameId = target?.frame.id;
  while (frameId && !ancestors.has(frameId)) {
    ancestors.add(frameId);
    const frame = observed.find(frame => frame.id === frameId);
    if (!frame || !readableFrame(frame)) throw new Error("A parent embedded page is unavailable. Look again or use the Browser panel before submitting.");
    frameId = frame.parentId;
  }
  let result: BrowserVerification | null = null;
  for (const frame of observed) {
    if (!readableFrame(frame)) continue;
    if (target && !ancestors.has(frame.id)) continue;
    const check = await frameEvaluate<BrowserVerification | null>(frame, VERIFICATION);
    if (check && (!result || ({ checking: 0, required: 1, failed: 2 }[check.state] > { checking: 0, required: 1, failed: 2 }[result.state]))) result = check;
  }
  checkLease();
  if (state.current !== current || state.revision !== revision) throw new Error("The browser page changed. Look again before acting.");
  return result;
}

const snapshotScript = (lookahead: number) => `(() => {
  ${BROWSER_ROOTS}
  const found = queryAll('a[href], button, input:not([type=hidden]), textarea, select, summary, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [role=option], [contenteditable=true]').filter(visible).slice(0, ${ELEMENTS_CAP});
  const elements = found.map((el, index) => {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    const label = (el.getAttribute("aria-label") || (el.labels && el.labels[0] && el.labels[0].innerText) || (type === "password" ? "" : el.value) || el.innerText || el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("name") || el.getAttribute("alt") || "").slice(0, ${80 + lookahead});
    const kind = tag === "a" ? "link" : tag === "input" ? (["submit", "button", "reset"].includes(type) ? "button" : type === "checkbox" || type === "radio" ? type : (type || "text") + " box") : tag === "textarea" ? "text box" : tag === "select" ? "choice" : el.getAttribute("role") || tag;
    return { ref: index + 1, kind, label, ...(tag === "a" ? { href: el.href.slice(0, ${200 + lookahead}) } : {}) };
  });
  return { snapshot: { url: location.href, title: document.title.slice(0, ${200 + lookahead}), text: pageText.slice(0, ${TEXT_CAP + lookahead}), elements, verification: ${VERIFICATION} }, nodes: found };
})()`;

export async function snapshot(): Promise<Snapshot> {
  const current = await tab();
  const state = control();
  const controller = await frameController(current);
  controller.refs.clear();
  const { frames: observed, omitted } = await frames(current), revision = state.revision;
  const cookies = await browserCookieValues(current, observed);
  const passwords = state.source === "perry" ? await (await import("../../server/browser-import-native")).ownPasswordValues(profileDirectory(state.scope)) : [];
  const { scrub, lookahead } = browserRedactor([...cookies, ...passwords, ...controller.secrets]);
  const references = new Map<number, FrameRef>(), elements: Element[] = [], text: string[] = [];
  let result: Snapshot | undefined;
  for (const frame of observed) {
    if (!readableFrame(frame)) continue;
    const objectGroup = "perry-snapshot";
    try {
      const remote = await frameEvaluate<{ objectId: string }>(frame, snapshotScript(lookahead), false, objectGroup);
      const properties = await frameCommand(frame.session, "Runtime.getProperties", { objectId: remote.objectId, ownProperties: true });
      const dataId = properties.result.find((property) => property.name === "snapshot")?.value?.objectId;
      const nodesId = properties.result.find((property) => property.name === "nodes")?.value?.objectId;
      const data = await frameCommand(frame.session, "Runtime.callFunctionOn", { objectId: dataId, functionDeclaration: "function() { return this; }", returnByValue: true });
      const part = data.result.value as Snapshot;
      result ??= { ...part, elements: [], frames: observed.map(item => ({ id: item.id, url: item.url, available: readableFrame(item) })) };
      const safeText = scrub(part.text, TEXT_CAP).replace(/\n{3,}/g, "\n\n").slice(0, TEXT_CAP);
      text.push(frame.parentId ? `[Frame ${frame.id}]\n${safeText}` : safeText);
      if (part.verification && (!result.verification || part.verification.state === "failed" || result.verification.state === "checking")) result.verification = part.verification;
      const nodes = await frameCommand(frame.session, "Runtime.getProperties", { objectId: nodesId, ownProperties: true });
      const entries = nodes.result.filter((property) => Number.isInteger(Number(property.name)) && Number(property.name) >= 0 && part.elements[Number(property.name)]).slice(0, ELEMENTS_CAP - elements.length);
      const described = await Promise.allSettled(entries.map((property) => frameCommand(frame.session, "DOM.describeNode", { objectId: property.value?.objectId })));
      for (let index = 0; index < entries.length; index++) {
        const property = entries[index], descriptor = described[index];
        if (descriptor.status === "rejected") throw descriptor.reason;
        const node = descriptor.value;
        const ref = elements.length + 1;
        references.set(ref, { frame, backendNodeId: Number(node.node.backendNodeId), url: part.url });
        elements.push({ ...part.elements[Number(property.name)], ref, ...(frame.parentId ? { frameId: frame.id } : {}) });
      }
    } finally { await releaseFrameObjects(frame.session, { objectGroup }); }
  }
  if (!result) throw new Error("The browser has no readable page. Refresh the view.");
  result.text = text.join("\n\n").slice(0, TEXT_CAP); result.elements = elements;
  checkLease();
  if (state.current !== current || state.revision !== revision) throw new Error("The browser page changed. Look again before acting.");
  // Numbered refs belong to this observation, including when the URL did not change.
  state.revision++;
  const lease = context.getStore();
  if (lease) lease.revision = state.revision;
  controller.refs = references;
  controller.swaps.clear();
  const publicUrl = scrub(result.url, 4096);
  return {
    source: state.source, identity: identity() ?? undefined, url: publicUrl.slice(0, 4096), ...(result.url.length > 4096 || publicUrl.length > 4096 ? { urlTruncated: true } : {}), title: scrub(result.title, 200).slice(0, 200),
    ...(result.verification ? { verification: result.verification } : {}),
    frames: result.frames?.map(frame => { const limit = Math.floor(4096 / observed.length), url = scrub(frame.url, limit); return { ...frame, url: url.slice(0, limit), ...(frame.url.length > limit || url.length > limit ? { urlTruncated: true } : {}) }; }),
    ...(omitted ? { omittedFrames: omitted } : {}),
    elements: result.elements.map(element => ({ ...element, label: scrub(element.label, 80).trim().replace(/\s+/g, " ").slice(0, 80), ...(element.href ? { href: scrub(element.href, 200).slice(0, 200) } : {}) })),
    text: result.text.slice(0, TEXT_CAP),
  };
}

export async function open(url: string): Promise<Snapshot> {
  beginAction();
  if (!/^https?:\/\//i.test(url)) throw new Error("Perry's browser opens http and https addresses only.");
  const current = await tab();
  await frameController(current);
  await settle(current, async () => {
    const navigation = await send(current, "Page.navigate", { url });
    if (navigation.errorText) throw new Error(`Navigation failed (${navigation.errorText}).`);
  }, 30_000);
  return await snapshot();
}

type Description = { kind: string; label: string; url: string; origin: string; frameId: string; submitLabel?: string; nativeSearch: boolean; search: boolean; password: boolean; submits: boolean };

export async function describe(ref: number): Promise<Description> {
  const current = await tab(), controller = await frameController(current);
  const cookies = await browserCookieValues(current, [...new Set([...controller.refs.values()].map(reference => reference.frame))]);
  const passwords = control().source === "perry" ? await (await import("../../server/browser-import-native")).ownPasswordValues(profileDirectory(control().scope)) : [];
  const { scrub, lookahead } = browserRedactor([...cookies, ...passwords, ...controller.secrets]);
  const found = await frameElement<Omit<Description, "frameId">>(current, ref, `
    const form = el.form || el.closest("form");
    const button = form && form.querySelector('button[type=submit], input[type=submit], button:not([type])');
    const type = (el.getAttribute("type") || "").toLowerCase();
    return {
      kind: el.tagName.toLowerCase(), url: el.ownerDocument.location.href, origin: el.ownerDocument.location.origin,
      label: (el.getAttribute("aria-label") || el.labels?.[0]?.innerText || el.innerText || (type === "password" ? "" : el.value) || el.getAttribute("title") || el.getAttribute("name") || "").slice(0, ${80 + lookahead}),
      submitLabel: button ? (button.innerText || button.value || button.getAttribute("aria-label") || "").slice(0, ${80 + lookahead}) : undefined,
      nativeSearch: el.tagName === "INPUT" && type === "search",
      search: type === "search" || Boolean(el.closest("[role=search]")) || /^(q|query|search|s)$/i.test(el.getAttribute("name") || ""),
      password: type === "password",
      submits: Boolean(form && ((el.tagName === "BUTTON" && el.type === "submit") || (el.tagName === "INPUT" && ["submit", "image"].includes(el.type)))),
    };
  `);
  const target = controller.refs.get(ref);
  if (!target) throw new Error("The embedded page changed. Look again before acting.");
  return { ...found, frameId: target.frame.id, label: scrub(found.label, 80).trim().replace(/\s+/g, " ").slice(0, 80), url: scrub(found.url, 4096).slice(0, 4096), ...(found.submitLabel ? { submitLabel: scrub(found.submitLabel, 80).trim().slice(0, 80) } : {}) };
}

async function frameAction(current: Tab, ref: number): Promise<FrameRef> {
  const controller = await frameController(current), target = controller.refs.get(ref);
  if (!target) throw new Error(`There is no element ${ref} on this page any more; look again for current numbers.`);
  const { frames: observed } = await frames(current);
  if (!observed.some(frame => frame.id === target.frame.id && readableFrame(frame)) || controller.refs.get(ref) !== target) throw new Error("The element's page changed. Look again before acting.");
  const ancestors: string[] = [];
  let frameId: string | undefined = target.frame.id;
  while (frameId && !ancestors.includes(frameId)) { ancestors.push(frameId); frameId = observed.find(frame => frame.id === frameId)?.parentId; }
  for (const listener of current.listeners) listener("Perry.frameAction", { sessionId: target.frame.session.sessionId ?? null, frameId: target.frame.id, ancestors });
  return target;
}

async function frameMutation<T>(current: Tab, target: FrameRef, action: (issued: () => void) => Promise<T>): Promise<T | undefined> {
  const controller = await frameController(current);
  if (controller.swaps.has(target.frame.id)) throw new Error("The embedded page changed. Look again before acting.");
  let issued = false;
  try { return await action(() => { issued = true; }); }
  catch (error) {
    checkLease();
    if (error instanceof ElementActionError || !issued || !controller.swaps.has(target.frame.id)) throw error;
    // A navigation can retire the renderer before the input command replies.
    // Its replacement document is observed after the action waiter completes.
    return undefined;
  }
}

export async function click(ref: number): Promise<Snapshot> {
  beginAction();
  const current = await tab();
  await settle(current, async () => {
    const target = await frameAction(current, ref);
    await frameElement(current, ref, 'el.scrollIntoView({block:"center",inline:"center"}); return true;');
    await frameCommand(target.frame.session, "DOM.scrollIntoViewIfNeeded", { backendNodeId: target.backendNodeId });
    const { quads } = await frameCommand(target.frame.session, "DOM.getContentQuads", { backendNodeId: target.backendNodeId });
    const quad = quads?.find((points: number[]) => points.length === 8);
    if (!quad) throw new Error("That element is no longer visible. Look again before acting.");
    const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
    await frameElement(current, ref, "return true;");
    await frameMutation(current, target, async issued => {
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
        await frameCommand(target.frame.session, "Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 }, type === "mouseMoved" ? undefined : issued);
      }
    });
  });
  return await snapshot();
}

async function focus(current: Tab, ref: number) {
  await frameElement(current, ref, `
    el.scrollIntoView({ block: "center", inline: "center" });
    el.focus();
    if (typeof el.select === "function") el.select();
    else if (el.isContentEditable) el.ownerDocument.execCommand("selectAll");
    return true;
  `);
}

async function enter(current: Session) {
  for (const type of ["keyDown", "keyUp"]) {
    await frameCommand(current, "Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) });
  }
}

export async function type(ref: number, text: string, submit: boolean, searchOrigin?: string): Promise<Snapshot> {
  beginAction();
  const current = await tab();
  await settle(current, async () => {
    const target = await frameAction(current, ref);
    await focus(current, ref);
    if (searchOrigin && !submit) {
      // A focus handler can move focus between CDP calls. Check and fill the
      // pinned input together, using the native setter as saved logins do.
      await frameMutation(current, target, issued => frameElement(current, ref, `
        if (el.ownerDocument.location.origin !== args[0] || !(el instanceof HTMLInputElement) ||
            el.type !== "search" || el.getRootNode().activeElement !== el ||
            el.disabled || el.readOnly) throw new Error('The search field changed');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, args[1]);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      `, [searchOrigin, text], issued));
      return;
    }
    await frameElement(current, ref, "return true;");
    await frameMutation(current, target, async issued => {
      await frameCommand(target.frame.session, "Input.insertText", { text }, issued);
      if (submit) await enter(target.frame.session);
    });
  });
  return await snapshot();
}

export async function choose(ref: number, option: string): Promise<Snapshot> {
  beginAction();
  const current = await tab();
  const picked = await settle(current, async () => {
    const target = await frameAction(current, ref);
    return await frameMutation(current, target, issued => frameElement<string | null>(current, ref, `
      if (el.tagName !== "SELECT") return null;
      const wanted = args[0].toLowerCase();
      const match = [...el.options].find(o => o.text.trim().toLowerCase() === wanted || o.value.toLowerCase() === wanted) || [...el.options].find(o => o.text.toLowerCase().includes(wanted));
      if (!match) return null;
      el.value = match.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return match.text;
    `, [option], issued));
  });
  if (picked === null) throw new Error(`Element ${ref} is not a choice with an option "${option}".`);
  return await snapshot();
}

export async function back(): Promise<Snapshot> {
  beginAction();
  const current = await tab();
  await settle(current, () => evaluate(current, "history.back(), true"));
  return await snapshot();
}

export async function signIn(login: { username?: string; value: string; url?: string }, usernameRef: number | undefined, passwordRef: number, submit: boolean): Promise<Snapshot> {
  beginAction();
  control().private = true; saveBrowserControl();
  const current = await tab(), controller = await frameController(current);
  const password = await describe(passwordRef), username = usernameRef === undefined ? undefined : await describe(usernameRef);
  if (!login.url || !onSite(password.origin, login.url) || !password.password || (username && (username.password || username.frameId !== password.frameId || username.origin !== password.origin || username.url !== password.url))) throw new Error("Saved login fields must belong to the same current document on the saved site. Look again before signing in.");
  if (!controller.secrets.has(login.value) && controller.secrets.size >= 50) throw new Error("Close and reopen this browser before using more saved logins.");
  controller.secrets.add(login.value);
  await settle(current, async () => {
    const target = await frameAction(current, passwordRef);
    const fill = async (ref: number, value: string, password: boolean, issued: () => void) => frameElement(current, ref, `
      if (!(el instanceof HTMLInputElement)) throw new Error('A saved login needs an input');
      if ((el.type === 'password') !== args[1]) throw new Error('The login field changed');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      el.focus(); setter.call(el, args[0]);
      el.dispatchEvent(new Event('input', {bubbles:true}));
      el.dispatchEvent(new Event('change', {bubbles:true}));
      return true;
    `, [value, password], issued);
    await frameMutation(current, target, async issued => {
      if (usernameRef !== undefined && login.username) await fill(usernameRef, login.username, false, issued);
      await fill(passwordRef, login.value, true, issued);
      if (submit) await enter(target.frame.session);
    });
  });
  return await snapshot();
}

/** A picture of the tab, saved in Perry's files folder; returns its path, for share_file. */
export async function screenshot(): Promise<string> {
  if (control().private) throw new Error("Capture is paused for private browsing. The owner can enable agent capture in the Browser panel.");
  const shot = await send(await tab(), "Page.captureScreenshot", { format: "png" }) as { data: string };
  mkdirSync(PATHS.files, { recursive: true });
  const path = join(PATHS.files, `browser-${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
  writeFileSync(path, Buffer.from(shot.data, "base64"));
  return path;
}

/** Pictures kept for the chat's steps; older ones are deleted, and their steps show none. */
const PREVIEWS_KEPT = 300;

/**
 * A small picture of the tab (half size, JPEG), for the step in the chat that
 * shows what the browser did. Saved in Perry's steps folder; returns its path.
 */
export async function preview(): Promise<string> {
  if (control().private) throw new Error("Agent capture is paused for private browsing.");
  const shot = await send(await tab(), "Page.captureScreenshot", { format: "jpeg", quality: 60, optimizeForSpeed: true, clip: { x: 0, y: 0, ...browserViewport(), scale: 0.5 } }) as { data: string };
  mkdirSync(PATHS.steps, { recursive: true });
  const path = join(PATHS.steps, `browser-${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 6)}.jpg`);
  writeFileSync(path, Buffer.from(shot.data, "base64"));
  const kept = readdirSync(PATHS.steps).filter((name) => name.startsWith("browser-")).sort();
  for (const old of kept.slice(0, Math.max(0, kept.length - PREVIEWS_KEPT))) rmSync(join(PATHS.steps, old), { force: true });
  return path;
}

/** Whether `url` is on the site a saved login is for: the same host, or one under it. */
export function onSite(url: string, site: string): boolean {
  try {
    const page = new URL(url), saved = new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`);
    if (saved.protocol === "https:" && page.protocol !== "https:") return false;
    const here = page.hostname.toLowerCase().replace(/^www\./, "");
    const there = saved.hostname.toLowerCase().replace(/^www\./, "");
    return here === there || here.endsWith(`.${there}`);
  } catch {
    return false;
  }
}

// --- Reading a page for read_page -------------------------------------------------------------------

/**
 * The checks read_page makes on its own fetches, made on every request the browser sends for it:
 * `request` before it goes (throwing refuses it), `address` on the address that answered.
 */
export type Guard = { request: (url: string) => Promise<void>; address: (url: string, ip: string) => void };
export type Rendered = { url: string; status: number; title: string; html: string };
/** How long a loaded page may keep drawing before it is read as it stands. */
const SETTLE_MS = 4_000;

/**
 * One page as the browser shows it, for read_page when a plain fetch was turned away (issue #158). It
 * gets a tab of its own, closed after, so a task going step by step in the browser's tab stays where
 * it was. The browser itself starts only now, the first time it is needed.
 *
 * Every request the page makes (the page, a redirect, a script's fetch) goes through `guard` before it
 * is sent, and an answer from an address that is not public spoils the read, so the browser reaches no
 * further than read_page's own fetch. A bot check that clears itself (a script that sets a cookie and
 * reloads) is waited out, up to `timeoutMs`; one that wants a person is still there at the end, which
 * the caller sees with `checking`. The HTML comes back for read_page to turn into text, the same way
 * as a fetched page, and is refused over `maxChars`.
 */
export async function render(url: string, options: { guard: Guard; timeoutMs: number; maxChars: number; checking: (html: string) => boolean; signal?: AbortSignal; isolated?: boolean }): Promise<Rendered> {
  const { guard, timeoutMs, maxChars, checking } = options;
  const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(options.signal ? [options.signal] : [])]);
  signal.throwIfAborted();
  const deadline = Date.now() + timeoutMs;
  const opened: { port?: number; id?: string; session?: Session; control?: Session; context?: string } = {};
  const dispose = async () => {
    opened.session?.ws.close();
    if (opened.context && opened.control?.ws.readyState === WebSocket.OPEN) {
      // Detaching also disposes the isolated context, even if Chrome cannot answer the cleanup command.
      const timer = setTimeout(() => opened.control?.ws.close(), 1_000);
      try { await send(opened.control, "Target.disposeBrowserContext", { browserContextId: opened.context }).catch(() => {}); }
      finally { clearTimeout(timer); }
    } else if (opened.id) await fetch(`http://127.0.0.1:${opened.port}/json/close/${opened.id}`, { signal: AbortSignal.timeout(1_000) }).catch(() => {});
    opened.control?.ws.close();
  };
  let abort: () => void = () => {};
  const late = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  const reading = (async (): Promise<Rendered> => {
    try {
      opened.port = (await tab()).port;
      signal.throwIfAborted();
      let target: { id: string; webSocketDebuggerUrl: string };
      if (options.isolated) {
        const version = await (await fetch(`http://127.0.0.1:${opened.port}/json/version`, { signal })).json() as { webSocketDebuggerUrl: string };
        opened.control = await connect(version.webSocketDebuggerUrl);
        signal.throwIfAborted();
        const context = await send(opened.control, "Target.createBrowserContext", { disposeOnDetach: true }) as { browserContextId: string };
        opened.context = context.browserContextId;
        signal.throwIfAborted();
        const created = await send(opened.control, "Target.createTarget", { url: "about:blank", browserContextId: opened.context }) as { targetId: string };
        opened.id = created.targetId;
        signal.throwIfAborted();
        const targets = await (await fetch(`http://127.0.0.1:${opened.port}/json/list`, { signal })).json() as Array<{ id: string; webSocketDebuggerUrl: string }>;
        const found = targets.find((item) => item.id === created.targetId);
        if (!found) throw new Error("Perry's public browser tab did not open.");
        target = found;
      } else {
        target = await (await fetch(`http://127.0.0.1:${opened.port}/json/new?about:blank`, { method: "PUT", signal })).json() as { id: string; webSocketDebuggerUrl: string };
      }
      opened.id = target.id;
      signal.throwIfAborted();
      const open = opened.session = await connect(target.webSocketDebuggerUrl);
      signal.throwIfAborted();
      const main = (await send(open, "Page.getFrameTree") as { frameTree: { frame: { id: string } } }).frameTree.frame.id;
      let refused: Error | null = null;
      let status = 0;
      open.listeners.add((method, params) => {
        if (method === "Fetch.requestPaused") {
          if (options.isolated && !["GET", "HEAD"].includes(params.request?.method ?? "")) {
            void send(open, "Fetch.failRequest", { requestId: params.requestId, errorReason: "AccessDenied" }).catch(() => {});
            return;
          }
          guard.request(params.request?.url ?? "").then(
            () => send(open, "Fetch.continueRequest", { requestId: params.requestId }),
            (error: Error) => {
              if (params.resourceType === "Document" && params.frameId === main) refused ??= error;
              return send(open, "Fetch.failRequest", { requestId: params.requestId, errorReason: "AccessDenied" });
            },
          ).catch(() => {});
        }
        // A redirect's answer arrives with the request it leads to; every other answer on its own.
        const answer = method === "Network.requestWillBeSent" ? params.redirectResponse : method === "Network.responseReceived" ? params.response : undefined;
        if (answer?.remoteIPAddress) {
          try { guard.address(answer.url, answer.remoteIPAddress); } catch (error) { refused ??= error as Error; }
        }
        if (method === "Network.responseReceived" && params.type === "Document" && params.frameId === main) status = params.response?.status ?? 0;
      });
      await send(open, "Page.enable");
      await send(open, "Network.enable");
      // A service worker's own fetches would pass the checks by, so the page asks the network directly.
      await send(open, "Network.setBypassServiceWorker", { bypass: true });
      // A browser started without Chrome's own user agent, which could not be learnt (launch): it still says Chrome here.
      const agent = await evaluate<string>(open, "navigator.userAgent");
      if (agent.includes("HeadlessChrome")) await send(open, "Network.setUserAgentOverride", { userAgent: agent.replace("HeadlessChrome", "Chrome") });
      await send(open, "Fetch.enable", { patterns: [{ urlPattern: "*" }] });
      const navigated = await send(open, "Page.navigate", { url }) as { errorText?: string };
      if (refused) throw refused;
      if (navigated.errorText) throw new Error(`Perry's browser could not open it either (${navigated.errorText}).`);

      // Until the page has loaded, is no longer a bot check, and its text has stopped growing; or, once it
      // is past a bot check and parsed, a few seconds more at most: a page with live prices never stops
      // drawing, and one full of ads may never finish loading.
      let chars = -1;
      let settled = Infinity;
      while (Date.now() < Math.min(deadline - 1_500, settled)) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        signal.throwIfAborted();
        if (refused) throw refused;
        const seen = await evaluate<{ state: string; chars: number; html: string }>(open,
          "({ state: document.readyState, chars: document.body ? document.body.innerText.length : 0, html: document.documentElement.outerHTML.slice(0, 200000) })").catch(() => null);
        if (!seen || seen.state === "loading" || checking(seen.html)) { chars = -1; settled = Infinity; continue; }
        settled = Math.min(settled, Date.now() + SETTLE_MS);
        if (seen.state === "complete" && seen.chars > 0 && seen.chars === chars) break;
        chars = seen.chars;
      }
      if (refused) throw refused;
      const page = await evaluate<{ url: string; title: string; html: string | null }>(open,
        `({ url: location.href, title: document.title, html: document.documentElement.outerHTML.length > ${maxChars} ? null : document.documentElement.outerHTML })`);
      if (page.html === null) throw new Error("The page is over the 5 MB limit.");
      return { url: page.url, status, title: page.title, html: page.html };
    } finally { await dispose(); }
  })();
  reading.catch(() => {});
  try {
    return await Promise.race([reading, late]);
  } finally {
    signal.removeEventListener("abort", abort);
    if (signal.aborted) await dispose();
  }
}
