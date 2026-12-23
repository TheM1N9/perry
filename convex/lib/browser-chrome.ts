import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { type Session, type Tab, connect, send } from "./browser-cdp";
import { closeBrowser, prepareTab } from "./browser-launch";
import { type Control, control, withBrowserView } from "./browser-state";
import { setBrowserFocus } from "./browser-tabs";

/** Perry's browser: a local owner's running Chrome, connected through its native debugging bridge instead (browser.ts). */

export async function attachChromeTab(state: Control, targetId: string, port: number): Promise<Tab> {
  const root = state.root!;
  const attached = z.object({ sessionId: z.string() }).parse(await send(root, "Target.attachToTarget", { targetId, flatten: true }));
  const tab: Tab = { ws: root.ws, parent: root, sessionId: attached.sessionId, next: 0, pending: root.pending, listeners: new Set(), targetId, child: null, port, idle: null };
  (root.children ??= new Map()).set(attached.sessionId, tab);
  state.connections.set(targetId, tab);
  await prepareTab(tab, state);
  return tab;
}

export async function disconnectChromeTab(scope: string, root: Session, open: Tab) {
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

export function forgetChromeTarget(state: Control, root: Session, targetId: string) {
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
