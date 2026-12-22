import { z } from "zod";
import { type CdpListener, type Tab, connect, send } from "./browser-cdp";
import { attachChromeTab, forgetChromeTarget } from "./browser-chrome";
import { closeBrowser, prepareTab, tab } from "./browser-launch";
import { context, control, saveBrowserControl, withBrowserView } from "./browser-state";

/** Perry's browser: what the dashboard's live view uses of it, the viewport, owner input, focus, and its tabs (browser.ts). */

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

export function setBrowserFocus(scope: string, open: Tab, enabled: boolean) {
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
