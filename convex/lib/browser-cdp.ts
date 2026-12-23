import { type ChildProcess } from "node:child_process";
import { checkLease, context, control } from "./browser-state";

/** Perry's browser: the DevTools protocol, the sessions over it, and commands sent on them (browser.ts). */

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };
/** A DevTools Protocol event's params: the fields Perry's listeners read. Chrome sends more. */
type CdpEvent = {
  sessionId?: string | null; frameId?: string; reason?: string; data?: string; waitingForDebugger?: boolean; requestId?: string; resourceType?: string; type?: string;
  frame?: { id: string; parentId?: string }; targetInfo?: { targetId: string; type?: string; url?: string; openerId?: string };
  request?: { method: string; url: string }; response?: CdpResponse; redirectResponse?: CdpResponse;
  [field: string]: unknown;
};
type CdpResponse = { url: string; remoteIPAddress?: string; status?: number; mimeType?: string };
export type CdpListener = (method: string, params: CdpEvent) => void;
export type FrameTree = { frame: { id: string; parentId?: string; url: string }; childFrames?: FrameTree[] };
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
export type CdpResult<M extends string> = M extends keyof CdpResults ? CdpResults[M] : unknown;
/** A DevTools connection to one tab. */
export type Session = { ws: WebSocket; next: number; pending: Map<number, Pending>; listeners: Set<CdpListener>; parent?: Session; sessionId?: string; children?: Map<string, Session> };
export type Tab = Session & { targetId: string; child: ChildProcess | null; port: number; idle: ReturnType<typeof setTimeout> | null; visibilityScript?: string; focusHolds?: number; focusPending?: Promise<void> };

/** Kept on globalThis, so every tool call in this server process drives the same browser. */


export async function connect(url: string, chrome = false): Promise<Session> {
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

export function send<M extends string>(tab: Session, command: M, params: object = {}, signal = context.getStore()?.signal, onSent?: () => void): Promise<CdpResult<M>> {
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

export async function evaluate<T>(open: Session, expression: string): Promise<T> {
  const result = await send(open, "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error("Browser page evaluation failed. Refresh the page.");
  return result.result.value as T;
}
