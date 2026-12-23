import { z } from "zod";
import type { BrowserIdentity, BrowserVerification } from "../../lib/browser-protocol";
import { type CdpListener, type CdpResult, type FrameTree, type Session, type Tab, send } from "./browser-cdp";
import { checkLease, context, control, pageChanged, withBrowserView } from "./browser-state";

/** Perry's browser: the page's frames, cross-site ones included, each element numbered across them, and what is redacted (browser.ts). */

export type Element = { ref: number; kind: string; label: string; href?: string; frameId?: string };
export type Snapshot = { source?: "perry" | "chrome"; url: string; urlTruncated?: boolean; title: string; text: string; elements: Element[]; frames?: Array<{ id: string; url: string; urlTruncated?: boolean; available: boolean }>; omittedFrames?: number; identity?: BrowserIdentity; verification?: BrowserVerification | null };

export const BROWSER_ROOTS = `
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}); };
  const roots = [document];
  for (let index = 0; index < roots.length && roots.length < 100; index++) for (const el of roots[index].querySelectorAll('*')) if (el.shadowRoot && roots.length < 100) roots.push(el.shadowRoot);
  const queryAll = selector => roots.flatMap(root => [...root.querySelectorAll(selector)]);
  const pageText = [document.body?.innerText || '', ...roots.slice(1).map(root => [...root.children].filter(el => visible(el) && !['STYLE', 'SCRIPT'].includes(el.tagName)).map(el => el.innerText || '').join('\\n'))].join('\\n');
`;

export const VERIFICATION = `(() => {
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
export type FrameRef = { frame: Frame & { contextId: number }; backendNodeId: number; url: string };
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

export function frameCommand<M extends string>(session: Session, method: M, params: object = {}, onSent?: () => void): Promise<CdpResult<M>> {
  const lifetime = frameSignals.get(session)?.signal, signal = context.getStore()?.signal;
  return send(session, method, params, lifetime && signal ? AbortSignal.any([lifetime, signal]) : lifetime ?? signal, onSent);
}

export async function frameController(current: Tab): Promise<FrameController> {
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

export function readableFrame(frame: Frame): frame is Frame & { contextId: number } { return frame.contextId !== null; }

export async function frames(current: Tab): Promise<{ frames: Frame[]; omitted: number }> {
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

export async function frameEvaluate<T>(frame: Frame, expression: string, byValue = true, objectGroup?: string): Promise<T> {
  if (!readableFrame(frame)) throw new Error("That embedded page is unavailable. Look again or use the Browser panel.");
  const result = await frameCommand(frame.session, "Runtime.evaluate", { expression, contextId: frame.contextId, awaitPromise: true, returnByValue: byValue, ...(objectGroup ? { objectGroup } : {}) });
  if (result.exceptionDetails) throw new Error("The embedded page changed. Look again before acting.");
  return (byValue ? result.result.value : result.result) as T;
}

export async function releaseFrameObjects(session: Session, params: { objectId: string } | { objectGroup: string }) {
  await withBrowserView(control().scope, () => send(session, "objectId" in params ? "Runtime.releaseObject" : "Runtime.releaseObjectGroup", params, AbortSignal.timeout(1000))).catch(() => {});
}

export function browserRedactor(values: string[]) {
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

export async function browserCookieValues(current: Tab, observed: Frame[]): Promise<string[]> {
  const parse = (value: unknown) => z.object({ cookies: z.array(z.object({ value: z.string() })) }).parse(value).cookies.map(cookie => cookie.value);
  if (control().source !== "chrome") return parse(await frameCommand(current, "Storage.getCookies"));
  const urls = new Map<Session, Set<string>>();
  for (const frame of observed) if (/^https?:\/\//i.test(frame.url)) {
    const group = urls.get(frame.session) ?? new Set<string>();
    group.add(frame.url); urls.set(frame.session, group);
  }
  return (await Promise.all([...urls].map(async ([session, addresses]) => parse(await frameCommand(session, "Network.getCookies", { urls: [...addresses] }))))).flat();
}

export class ElementActionError extends Error {}

export async function frameElement<T>(current: Tab, ref: number, body: string, args: unknown[] = [], onSent?: () => void): Promise<T> {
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
