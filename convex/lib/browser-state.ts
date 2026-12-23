import { PROFILE } from "./browser-paths";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { BrowserIdentity } from "../../lib/browser-protocol";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { type Session, type Tab, send } from "./browser-cdp";
import { closeBrowser } from "./browser-launch";
import { releaseOwnerInput, retainBrowserFocus } from "./browser-tabs";

/** Perry's browser: each chat's control state, its profiles, and the leases that bind an agent step, the owner and a viewer to it (browser.ts). */

export type Control = {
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
export const states = (globalThis as typeof globalThis & { __perryBrowsers?: Map<string, Control>; __perryBrowserContext?: AsyncLocalStorage<Lease>; __perryBrowserProfileTransfers?: Set<string>; __perryBrowserClosingProfiles?: Set<string> });
export const context = states.__perryBrowserContext ??= new AsyncLocalStorage<Lease>();
states.__perryBrowsers ??= new Map();
export const profileTransfers = states.__perryBrowserProfileTransfers ??= new Set<string>();
export const closingProfiles = states.__perryBrowserClosingProfiles ??= new Set<string>();
export function control(scope = context.getStore()?.control.scope ?? "public-reader"): Control {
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
export function retire(state: Control) {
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
export function checkLease() {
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

export function pageChanged(state: Control) {
  state.revision++;
  if (state.ownerPointer) {
    const tab = state.current;
    void withBrowserView(state.scope, releaseOwnerInput).catch(() => {
      if (state.current === tab) state.error = "Browser input could not be released. Reopen the browser before continuing.";
    });
  }
}
export function beginAction() {
  checkLease();
  const lease = context.getStore();
  if (lease) lease.started = true;
}

export const IDLE_MS = 10 * 60_000;
export const STARTUP_MS = 60_000;
export const TEXT_CAP = 12_000;
export const ELEMENTS_CAP = 150;
