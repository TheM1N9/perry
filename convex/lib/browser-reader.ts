import { type Session, connect, evaluate, send } from "./browser-cdp";
import { tab } from "./browser-launch";

/** Perry's browser: one page as the browser shows it, for read_page (browser.ts). */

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
