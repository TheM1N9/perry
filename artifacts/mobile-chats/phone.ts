// The phone app in headless Chrome, for the end-to-end checks that drive it (run.ts here, ../apps-integration):
// its Expo web export, a Chrome with a fake microphone and camera, and the taps, typing and reads a check needs,
// over the DevTools protocol.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The app as a web page: `PERRY_E2E_WEB` when set, else exported now from `mobile/` into `out`. */
export function webExport(repo: string, out: string): string {
  if (process.env.PERRY_E2E_WEB) return process.env.PERRY_E2E_WEB;
  rmSync(out, { recursive: true, force: true });
  const exported = spawnSync("pnpm", ["--dir", join(repo, "mobile"), "exec", "expo", "export", "--platform", "web", "--output-dir", out], { stdio: "inherit" });
  if (exported.status !== 0) throw new Error("expo export --platform web failed");
  return out;
}

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".ttf": "font/ttf", ".json": "application/json", ".ico": "image/x-icon" };

/** Answer with a file of the export, or its index.html for an app route. */
export function serveExport(web: string, pathname: string, res: ServerResponse) {
  const file = join(web, pathname);
  const path = existsSync(file) && statSync(file).isFile() ? file : join(web, "index.html");
  res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream" });
  res.end(readFileSync(path));
}

type Message = { id?: number; method?: string; params?: any; result?: any; error?: { message: string } };

/**
 * A headless Chrome with one page, sized like a phone, with a fake microphone. `secure` names an http origin to
 * treat as secure (a LAN address, for the microphone). `until` is the check's own wait.
 */
export async function openPhone(options: { origin: string; outDir: string; until: (test: () => Promise<boolean> | boolean, what: string, seconds?: number) => Promise<void>; secure?: string; args?: string[] }) {
  const { origin, outDir, until } = options;
  const browser = process.env.PERRY_E2E_BROWSER ?? (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");
  const profile = mkdtempSync(join(tmpdir(), "phone-chrome-"));
  const port = 9300 + Math.floor(Math.random() * 500);
  const chrome: ChildProcess = spawn(browser, ["--headless=new", "--no-first-run", "--no-default-browser-check", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    "--window-size=430,900", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--disable-background-networking", "--password-store=basic",
    ...(options.secure ? [`--unsafely-treat-insecure-origin-as-secure=${options.secure}`] : []), ...(options.args ?? []), "about:blank"], { stdio: "ignore" });
  let target: { webSocketDebuggerUrl: string } | undefined;
  await until(async () => { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>).find((t) => t.type === "page"); return Boolean(target); }, "Chrome", 30);
  const ws = new WebSocket(target!.webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
  let nextId = 0;
  const waiting = new Map<number, (message: Message) => void>();
  const listeners: Array<(message: Message) => void> = [];
  const pageErrors: string[] = [];
  const consoleLog: string[] = [];
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as Message;
    if (message.id) waiting.get(message.id)?.(message);
    if (message.method === "Runtime.consoleAPICalled" && /error|warn/.test(message.params.type)) consoleLog.push(message.params.args.map((a: { value?: unknown; description?: string }) => a.value ?? a.description ?? "").join(" ").slice(0, 400));
    if (message.method === "Runtime.exceptionThrown") pageErrors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    for (const listener of [...listeners]) listener(message);
  });
  const send = (method: string, params: object = {}) => new Promise<any>((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, (message) => { waiting.delete(id); if (message.error) reject(new Error(`${method}: ${message.error.message}`)); else resolve(message.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const js = async (expression: string) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const shot = async (name: string) => writeFileSync(join(outDir, `${name}.png`), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Browser.grantPermissions", { origin, permissions: ["audioCapture"] }).catch(() => {});
  await send("Page.setInterceptFileChooserDialog", { enabled: true });
  const sel = (s: string) => JSON.stringify(s);
  const visible = (selector: string) => js(`(() => { const e = document.querySelector(${sel(selector)}); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`) as Promise<boolean>;
  const center = async (selector: string) => {
    const box = await js(`(() => { const e = [...document.querySelectorAll(${sel(selector)})].filter(e => e.getBoundingClientRect().height > 0).pop(); if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!box) throw new Error(`not on the page: ${selector}`);
    return box as { x: number; y: number };
  };
  const mouse = (type: string, x: number, y: number) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, pointerType: "mouse" });
  const tap = async (selector: string) => { const { x, y } = await center(selector); await mouse("mouseMoved", x, y); await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y); };
  /** Waits for the field first: the composer is named for the reply it would steer until the page hears that it ended. */
  const type = async (selector: string, text: string) => {
    await until(() => visible(selector), `on the page: ${selector}`, 20);
    await tap(selector);
    await js(`(() => { const e = document.querySelector(${sel(selector)}); e.focus(); })()`);
    await send("Input.insertText", { text });
  };
  /** Tap the visible button whose text is `label` (or, with `role`, another role's). */
  const tapText = async (label: string, role = "button") => {
    await js(`(() => { const e = [...document.querySelectorAll('[role="${role}"]')].find(e => e.innerText.trim() === ${sel(label)} && e.getBoundingClientRect().height > 0); e.setAttribute("data-e2e", "tap"); return true; })()`);
    await tap('[data-e2e="tap"]');
    await js(`document.querySelector('[data-e2e="tap"]')?.removeAttribute("data-e2e")`);
  };
  const text = () => js(`document.body.innerText`) as Promise<string>;
  const count = (selector: string) => js(`document.querySelectorAll(${sel(selector)}).length`) as Promise<number>;
  const go = (path: string) => js(`window.location.assign(${sel(origin + path)})`);
  const pickFile = (path: string) => new Promise<void>((resolve) => {
    const listener = async (message: Message) => {
      if (message.method !== "Page.fileChooserOpened") return;
      listeners.splice(listeners.indexOf(listener), 1);
      await send("DOM.setFileInputFiles", { files: [path], backendNodeId: message.params.backendNodeId });
      resolve();
    };
    listeners.push(listener);
  });
  const diagnose = async () => ({ url: await js(`location.href`).catch(() => null), text: String(await js(`document.body.innerText`).catch(() => "")).slice(0, 1500), console: consoleLog.slice(-20), errors: pageErrors.slice(-10) });
  /** Ends Chrome, and deletes its profile once it has really gone. */
  const close = async () => {
    try { ws.close(); } catch { /* already closed: nothing to let go */ }
    if (chrome.exitCode === null && chrome.signalCode === null) {
      const exited = new Promise((resolve) => chrome.once("exit", resolve));
      chrome.kill("SIGKILL");
      await Promise.race([exited, sleep(5_000)]);
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  };
  return { send, js, shot, visible, center, mouse, tap, type, tapText, text, count, go, pickFile, diagnose, close, listeners, pageErrors, consoleLog, sel };
}
export type Phone = Awaited<ReturnType<typeof openPhone>>;
