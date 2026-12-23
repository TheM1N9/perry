import { z } from "zod";
import type { BrowserVerification } from "../../lib/browser-protocol";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PATHS } from "../../runner/home";
import { type Session, type Tab, evaluate, send } from "./browser-cdp";
import { BROWSER_ROOTS, type Element, ElementActionError, type FrameRef, type Snapshot, VERIFICATION, browserCookieValues, browserRedactor, frameCommand, frameController, frameElement, frameEvaluate, frames, readableFrame, releaseFrameObjects } from "./browser-frames";
import { tab } from "./browser-launch";
import { ELEMENTS_CAP, TEXT_CAP, beginAction, checkLease, context, control, identity, profileDirectory, saveBrowserControl } from "./browser-state";
import { browserViewport } from "./browser-tabs";

/** Perry's browser: waiting for a page to settle, reading it, and the agent's actions on it (browser.ts). */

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
