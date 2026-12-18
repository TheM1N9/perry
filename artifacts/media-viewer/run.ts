import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

// PERRY_E2E_BROWSER=/usr/bin/google-chrome bun artifacts/media-viewer/run.ts <fixtures dir> <out dir> [before]   (pnpm build first; README.md makes the fixtures)
// E2E for the media viewer. Ways it could fail:
//  1. the collage is a wall (more than 4 tiles) or has no "+N"; 2. the viewer doesn't open, or opens without the counter;
//  3. → doesn't reach the video, or the video doesn't play; 4. the video keeps playing after it is left or closed;
//  5. Esc doesn't close or focus isn't restored; 6. a .zip shows a sentence instead of the download card;
//  7. the Files panel shows text thumbnails; 8. the Library tile doesn't open the viewer;
//  9. the document keydown listener (or the dialog) outlives a close: listeners pile up over days.
const [FIX, OUT, MODE] = process.argv.slice(2);
if (!FIX || !OUT) throw new Error("usage: bun artifacts/media-viewer/run.ts <fixtures> <out> [before]");
const BEFORE = MODE === "before";
mkdirSync(OUT, { recursive: true });

const world = mkdtempSync(join(tmpdir(), "media-viewer-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "media-viewer", outDir: join(world, "out"), engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: {
    PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    PERRY_EMBED_MODEL: "choose-engine-fixture",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts", "choose-engine", "embedding.mjs")).href}`,
  },
});
const { BASE, KEY, check, until, call } = app;
let browser: Awaited<ReturnType<typeof app.openBrowser>>;
const js = <T = unknown>(expression: string) => browser.evaluate(expression) as Promise<T>;
/** A function run in the page with these values: its text never changes with them (artifacts/ux-chat/agents.ts). */
const page = async <T, A extends unknown[]>(run: (...args: A) => T, ...args: A): Promise<Awaited<T>> => {
  const { result: { objectId } } = await browser.send("Runtime.evaluate", { expression: "globalThis" }) as { result: { objectId: string } };
  const answer = await browser.send("Runtime.callFunctionOn", { objectId, functionDeclaration: String(run), arguments: args.map((value) => ({ value })), awaitPromise: true, returnByValue: true }) as { result: { value: Awaited<T> }; exceptionDetails?: { text: string; exception?: { description?: string } } };
  if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
  return answer.result.value;
};
/** Marks the element in the reply that says these words, so the page code that follows names it by a fixed selector (MARKED). */
const mark = (words: string, selector: string) => page((words: string, selector: string) => {
  document.querySelectorAll("[data-e2e-marked]").forEach((el) => el.removeAttribute("data-e2e-marked"));
  const found = [...document.querySelectorAll('[data-message-id][data-role="assistant"]')].find((m) => (m as HTMLElement).innerText.includes(words))?.querySelector(selector);
  found?.setAttribute("data-e2e-marked", "");
  return Boolean(found);
}, words, selector);
const MARKED = `document.querySelector("[data-e2e-marked]")`;
const shot = async (name: string) => {
  await sleep(450);
  const image = await browser.send("Page.captureScreenshot", { format: "png" }) as { data: string };
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(image.data, "base64"));
};
const KEYS: Record<string, { code: string; keyCode: number }> = { Enter: { code: "Enter", keyCode: 13 }, Escape: { code: "Escape", keyCode: 27 }, ArrowRight: { code: "ArrowRight", keyCode: 39 }, ArrowLeft: { code: "ArrowLeft", keyCode: 37 }, Backspace: { code: "Backspace", keyCode: 8 } };
const press = async (key: string) => {
  const { code, keyCode } = KEYS[key]!;
  await browser.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode, ...(key === "Enter" ? { text: "\r" } : {}) });
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode });
};
const step = async (name: string, run: () => Promise<unknown>) => {
  try { check(name, true, await run()); } catch (error) {
    check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1200));
    try { await shot(`FAILED-${name}`); } catch { /* browser gone */ }
  }
};
const click = (selector: string) => page((selector: string) => { const el = document.querySelector(selector) as HTMLElement | null; if (!el) return false; el.scrollIntoView({ block: "center" }); el.focus(); el.click(); return true; }, selector);
const view = async (phone: boolean, dark: boolean) => {
  await browser.send("Emulation.setDeviceMetricsOverride", phone ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
};
// The chat holds to its newest message while it settles, so scroll until the element stays where it was put.
const reveal = async (element: string) => {
  for (let i = 0; i < 6; i++) {
    await js(`(${element}).scrollIntoView({ block: "center" }), true`);
    await sleep(500);
    if (await js<boolean>(`(() => { const r = (${element}).getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`)) return;
  }
};
const viewerOpen = () => js<boolean>(`Boolean(document.querySelector('[data-media-viewer]'))`);
const keydownListeners = async () => {
  const { result } = await browser.send("Runtime.evaluate", { expression: "document" }) as { result: { objectId: string } };
  const { listeners } = await browser.send("DOMDebugger.getEventListeners", { objectId: result.objectId }) as { listeners: Array<{ type: string }> };
  return listeners.filter((listener) => listener.type === "keydown").length;
};

let chat = "";
try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  let runner = app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner", 120);
  await call("installation:setDefaultAccess", { access: "supervised" });
  await call("dashboard:skipOnboarding", { key: KEY });
  browser = await app.openBrowser();
  chat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: chat, title: "Trip" });
  const openChat = async () => {
    await browser.send("Page.navigate", { url: `${BASE}/chat/${chat}` });
    await until(() => js<boolean>(`Boolean(document.querySelector('#composer')) && !document.querySelector('[data-skeleton]')`), "the chat", 30);
    await sleep(800);
  };
  await openChat();

  const sends: Array<[string, string[]]> = [
    ["Photos and clips from the trip", ["harbour.jpg", "sunset.jpg", "meadow.jpg", "orchid.jpg", "dunes.jpg", "walkthrough.mp4", "portrait-clip.mp4"]],
    ["The cover", ["cover.jpg"]],
    ["Voice memo", ["voice-memo.m4a"]],
    ["The report", ["report.pdf"]],
    ["Project files", ["project-files.zip"]],
  ];
  // Sent as the composer sends them (store each file through /api/media, register it, send), from the page itself.
  const TYPES: Record<string, string> = { jpg: "image/jpeg", mp4: "video/mp4", m4a: "audio/mp4", pdf: "application/pdf", zip: "application/zip" };
  await step("sendMessages", async () => {
    for (const [text, files] of sends) {
      const messageKey = crypto.randomUUID();
      const attachmentIds: string[] = [];
      for (const [index, file] of files.entries()) {
        const bytes = readFileSync(join(FIX, file));
        const localPath = await page(async (base64: string, name: string, upload: string) => {
          const bin = atob(base64); const body = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) body[i] = bin.charCodeAt(i);
          const r = await fetch("/api/media", { method: "POST", headers: { "x-file-name": encodeURIComponent(name), "x-upload-id": upload }, body });
          if (!r.ok) throw new Error(await r.text()); return (await r.json() as { path: string }).path;
        }, bytes.toString("base64"), file, `${messageKey}-${index}`);
        attachmentIds.push(await call<string>("dashboard:registerAttachment", { key: KEY, conversationId: chat, messageKey, localPath, fileName: file, contentType: TYPES[file.split(".").pop()!], size: bytes.length }));
      }
      await call("dashboard:sendChat", { key: KEY, id: chat, text, attachmentIds, messageKey, mode: "auto" });
      await sleep(1500);
      await until(async () => !(await app.getChat(chat)).isRunning, "the reply", 90);
    }
    await openChat();
  });

  // Perry's own media, as a turn makes it: claimed and finished through the runner's own calls (runner/index.ts), with
  // the runner stopped so it doesn't take the turn first. Its files sit where Perry saved them: linked by a file-change
  // step (a reply's pictures and links), or returned with the turn (attachments).
  const deck = join(world, "perry-files", "launch");
  mkdirSync(deck, { recursive: true });
  const saved = (name: string) => { const path = join(deck, name); writeFileSync(path, readFileSync(join(FIX, name))); return path; };
  let made = "";
  const carousel = Array.from({ length: 7 }, (_, i) => saved(`carousel-${i + 1}.png`));
  const slides = Array.from({ length: 7 }, (_, i) => saved(`slide-${i + 1}.png`));
  const [render, script] = [saved("render.mp4"), saved("script.md")];
  await step("perryReplies", async () => {
    made = await call<string>("dashboard:createChat", { key: KEY });
    await call("dashboard:renameChat", { key: KEY, id: made, title: "Launch" });
    app.stop(runner);
    await sleep(3000);
    const token = app.rows("runners")[0]!.token as string;
    const turn = async (ask: string, response: string, linked: string[], media: Array<{ localPath: string; fileName: string; contentType: string }> = []) => {
      await call("dashboard:sendChat", { key: KEY, id: made, text: ask, mode: "auto" });
      await until(() => app.turnsOf(made).some((t) => t.status === "queued"), "the turn queued", 20);
      const id = app.turnsOf(made).find((t) => t.status === "queued")!._id;
      // A turn is claimable once Perry has prepared it (its context, the engine's readiness).
      await until(async () => Boolean(await call("codex:claimTurn", { token, id })), `claiming ${JSON.stringify(app.turnsOf(made).find((t) => t._id === id))}`, 30);
      // One file-change step per file written, as an engine reports them (a step's name is cut at 300 characters).
      if (linked.length) await call("codex:traceTurn", { token, id, spans: linked.map((path, i) => ({ kind: "fileChange", callId: `write-${id}-${i}`, name: path, status: "ok", startedAt: Date.now() - 500, endedAt: Date.now() })) });
      await call("codex:finishTurn", { token, id, response, media });
      await until(async () => !(await app.getChat(made)).isRunning, "the reply saved", 30);
    };
    await turn("Make the launch carousel", `Here's the carousel, seven slides:\n\n${carousel.map((path, i) => `![Slide ${i + 1}](${path})`).join("\n")}\n\nWant a different cover?`, carousel);
    await turn("Render the walkthrough", `Rendered:\n\n[render.mp4](${render})\n\nThe narration is in [script.md](${script}).`, [render, script]);
    await turn("Send me the deck and the clip", "The deck and the clip.", [], [...slides.map((path) => ({ localPath: path, fileName: path.split("/").pop()!, contentType: "image/png" })), { localPath: render, fileName: "render.mp4", contentType: "video/mp4" }]);
    runner = app.start("runner");
    await until(async () => (await app.computers()).some((c) => c.online), "the runner back", 120);
  });

  const variants: Array<[string, boolean, boolean]> = BEFORE ? [["desktop-light", false, false]] : [["desktop-light", false, false], ["desktop-dark", false, true], ["phone-light", true, false], ["phone-dark", true, true]];
  for (const [label, phone, dark] of variants) {
    await view(phone, dark);
    await openChat();
    const first = BEFORE ? 'button[aria-label="Preview harbour.jpg"]' : '[data-collage] button';
    await step(`${label}-collage`, async () => {
      await reveal(`document.querySelector('[data-collage]') ?? document.querySelector('button[aria-label="Preview harbour.jpg"]')`);
      const tiles = BEFORE ? null : await js<{ tiles: number; more: string }>(`(() => { const c = document.querySelector('[data-collage]'); return { tiles: c.querySelectorAll(':scope > div').length, more: c.innerText.trim() }; })()`);
      if (tiles && (tiles.tiles !== 4 || tiles.more !== "+3")) throw new Error(JSON.stringify(tiles));
      const stray = await js<number>(`[...document.querySelectorAll('button')].filter((b) => b.innerText.trim() === "Preview").length`);
      if (!BEFORE && stray) throw new Error(`${stray} "Preview" text buttons`);
      await shot(`${label}-1-collage`);
      return tiles;
    });
    await step(`${label}-viewer-image`, async () => {
      await click(first);
      await until(() => js<boolean>(BEFORE ? `Boolean(document.querySelector('[data-slot="dialog-content"] img')?.complete)` : `Boolean(document.querySelector('[data-media-viewer] img')?.complete)`), "the viewer", 10);
      const count = BEFORE ? "" : await js<string>(`document.querySelector('[data-viewer-count]')?.innerText ?? ""`);
      if (!BEFORE && count !== "1 / 7") throw new Error(`counter ${count}`);
      await shot(`${label}-2-viewer-image`);
      return count;
    });
    if (!BEFORE) await step(`${label}-viewer-video`, async () => {
      for (let i = 0; i < 5; i++) { await press("ArrowRight"); await sleep(250); }
      await until(() => js<boolean>(`(() => { const v = document.querySelector('[data-media-viewer] video'); return Boolean(v && !v.paused && v.currentTime > 0.4); })()`), "the video playing", 10);
      const state = await js<{ count: string; name: string }>(`({ count: document.querySelector('[data-viewer-count]').innerText, name: document.querySelector('[data-media-viewer] h2')?.innerText })`);
      await shot(`${label}-3-viewer-video-playing`);
      await press("ArrowRight");
      // The next clip plays, and it is the only thing playing: the one left behind stopped.
      await until(() => js<boolean>(`(() => { const v = document.querySelector('[data-media-viewer] video'); return Boolean(v && !v.paused && v.src.includes("/api/media/")); })()`), "the next clip playing", 10);
      const next = await js<string[]>(`[...document.querySelectorAll('video, audio')].filter((m) => !m.paused).map((m) => m.closest('[data-media-viewer]') ? "viewer" : "page")`);
      if (next.length !== 1 || next[0] !== "viewer" || state.name === await js<string>(`document.querySelector('[data-media-viewer] h2').innerText`)) throw new Error(`playing: ${next}`);
      await press("Escape");
      await until(async () => !(await viewerOpen()), "the viewer closed", 5);
      await sleep(300);
      const playing = await js<number>(`[...document.querySelectorAll('video, audio')].filter((m) => !m.paused).length`);
      const focus = await js<string>(`document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName`);
      if (playing) throw new Error(`${playing} still playing after close`);
      if (focus !== "Preview harbour.jpg") throw new Error(`focus went to ${focus}`);
      return { ...state, focus };
    });
    else { await press("Escape"); await sleep(400); }
    await step(`${label}-document`, async () => {
      await click(`${BEFORE ? "button" : "a"}[aria-label="Preview project-files.zip"]`);
      await until(() => js<boolean>(BEFORE ? `Boolean(document.querySelector('[data-slot="dialog-content"]'))` : `Boolean(document.querySelector('[data-preview-none] a[download]'))`), "the download card", 10);
      await shot(`${label}-4-document`);
      await press("Escape");
      await sleep(400);
    });
    if (BEFORE) continue;
    await step(`${label}-audio-and-pdf`, async () => {
      await reveal(`document.querySelector('[data-media-player="audio"]')`);
      await shot(`${label}-4b-audio-pdf-inline`);
      await click(`${BEFORE ? "button" : "a"}[aria-label="Preview report.pdf"]`);
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-media-viewer] iframe'))`), "the PDF", 10);
      await sleep(800);
      await shot(`${label}-4c-viewer-pdf`);
      await press("Escape");
      await until(async () => !(await viewerOpen()), "closed", 5);
    });
    await step(`${label}-files-panel`, async () => {
      await click('[data-chat-panel-toggle]');
      await sleep(500);
      if (!await js<boolean>(`Boolean(document.querySelector('[data-surface="files"]'))`)) {
        await js(`(() => { const b = [...document.querySelectorAll('button, [role="option"], [role="menuitem"], a')].find((b) => /^Files\\b/.test(b.innerText.trim()) || b.getAttribute('aria-label') === "Files"); b?.click(); return Boolean(b); })()`);
      }
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-surface="files"] button[aria-label="Gallery view"]'))`), "the Files panel", 15);
      await click('[data-surface="files"] button[aria-label="Gallery view"]');
      await until(() => js<boolean>(`document.querySelectorAll('[data-surface="files"] .grid > div').length >= 11`), "the gallery", 20);
      await sleep(1200);
      const words = await js<string[]>(`[...document.querySelectorAll('[data-surface="files"] .aspect-video')].map((t) => t.innerText.trim()).filter(Boolean)`);
      if (words.length) throw new Error(`thumbnail text: ${words}`);
      await shot(`${label}-5-files-panel`);
      await js(`[...document.querySelectorAll('[data-surface="files"] .grid button')].find((b) => b.innerText.includes("report.pdf"))?.click(), true`);
      await until(viewerOpen, "the viewer from Files", 10);
      const count = await js<string>(`document.querySelector('[data-viewer-count]')?.innerText ?? ""`);
      const source = await js<string>(`document.querySelector('[data-file-source]')?.innerText ?? ""`);
      if (!/^\d+ \/ \d+$/.test(count) || !source.includes("Trip")) throw new Error(JSON.stringify({ count, source }));
      await sleep(800);
      await shot(`${label}-6-files-viewer`);
      // → walks the files as listed.
      await press(count.startsWith(count.split(" / ")[1]!) ? "ArrowLeft" : "ArrowRight");
      await until(async () => (await js<string>(`document.querySelector('[data-viewer-count]')?.innerText ?? ""`)) !== count, "the next listed file", 5);
      await press("Escape");
      await until(async () => !(await viewerOpen()), "closed", 5);
      await click('[data-chat-panel-toggle]');
      return { count, source };
    });
    const counter = () => js<string>(`document.querySelector('[data-viewer-count]')?.innerText ?? ""`);
    await step(`${label}-perry-markdown`, async () => {
      await browser.send("Page.navigate", { url: `${BASE}/chat/${made}` });
      await until(() => mark("seven slides", "[data-media-run] [data-collage]"), "the carousel collage", 30);
      await mark("seven slides", "[data-media-run]");
      await reveal(MARKED);
      await mark("seven slides", "[data-collage]");
      const tiles = await js<{ tiles: number; more: string }>(`(() => { const c = ${MARKED}; return { tiles: c.querySelectorAll(':scope > div').length, more: c.innerText.trim() }; })()`);
      if (tiles.tiles !== 4 || tiles.more !== "+3") throw new Error(JSON.stringify(tiles));
      await shot(`${label}-8-perry-markdown-collage`);
      const before = await js<number>(`performance.getEntriesByType("resource").length`);
      await mark("seven slides", "[data-collage] button");
      await js(`${MARKED}.click(), true`);
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-media-viewer] img')?.complete)`), "the viewer", 10);
      if (await counter() !== "1 / 7") throw new Error(`counter ${await counter()}`);
      await shot(`${label}-9-perry-markdown-viewer`);
      for (let i = 0; i < 2; i++) { await press("ArrowRight"); await sleep(250); }
      // The tiles' pictures (and the one loaded ahead) come from the cache: nothing is fetched twice.
      const fetched = await page((from: number) => performance.getEntriesByType("resource").slice(from).filter((e) => /carousel|api\/media/.test(e.name))
        .map((e) => ({ name: e.name.split("/").pop() ?? "", bytes: (e as PerformanceResourceTiming).transferSize })), before);
      const refetched = fetched.filter((entry) => entry.bytes > 0);
      for (let i = 0; i < 4; i++) { await press("ArrowRight"); await sleep(250); }
      const last = await counter();
      await press("Escape");
      await until(async () => !(await viewerOpen()), "closed", 5);
      if (last !== "7 / 7") throw new Error(`walked to ${last}`);
      if (refetched.length) throw new Error(`fetched again: ${JSON.stringify(refetched)}`);
      return { tiles, fetched, last };
    });
    await step(`${label}-perry-video-link`, async () => {
      await mark("Rendered", "[data-media-run]");
      await reveal(MARKED);
      if (!await mark("Rendered", "[data-media-run] video")) throw new Error("no video tile");
      await shot(`${label}-10-perry-video-tile`);
      await mark("Rendered", "[data-media-run] button");
      await js(`${MARKED}.click(), true`);
      await until(() => js<boolean>(`(() => { const v = document.querySelector('[data-media-viewer] video'); return Boolean(v && !v.paused && v.currentTime > 0.3); })()`), "the video playing", 10);
      const count = await counter();
      await shot(`${label}-11-perry-video-viewer`);
      await press("ArrowRight");
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-media-viewer] [data-text-preview]'))`), "the script", 10);
      const script = await js<string>(`document.querySelector('[data-viewer-count]').innerText + " " + document.querySelector('[data-media-viewer] h2').innerText`);
      await press("Escape");
      await until(async () => !(await viewerOpen()), "closed", 5);
      if (count !== "1 / 2") throw new Error(`counter ${count}`);
      return { count, script };
    });
    await step(`${label}-perry-attachments`, async () => {
      await mark("The deck and the clip", "[data-collage]");
      await reveal(MARKED);
      const tiles = await js<number>(`Number(${MARKED}.dataset.collage)`);
      if (tiles !== 8) throw new Error(`collage of ${tiles}`);
      await shot(`${label}-12-perry-attachments-collage`);
      await mark("The deck and the clip", "[data-collage] button");
      await js(`${MARKED}.click(), true`);
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-media-viewer] img')?.complete)`), "the viewer", 10);
      const first = await counter();
      for (let i = 0; i < 7; i++) { await press("ArrowRight"); await sleep(200); }
      await until(() => js<boolean>(`(() => { const v = document.querySelector('[data-media-viewer] video'); return Boolean(v && !v.paused); })()`), "the clip playing", 10);
      const last = await counter();
      await shot(`${label}-13-perry-attachments-viewer`);
      await press("Escape");
      await until(async () => !(await viewerOpen()), "closed", 5);
      if (first !== "1 / 8" || last !== "8 / 8") throw new Error(`${first} → ${last}`);
      return { first, last };
    });
    await step(`${label}-perry-files`, async () => {
      await click('[data-chat-panel-toggle]');
      await sleep(500);
      if (!await js<boolean>(`Boolean(document.querySelector('[data-surface="files"]'))`)) {
        await js(`(() => { const b = [...document.querySelectorAll('button, [role="option"], [role="menuitem"], a')].find((b) => /^Files\\b/.test(b.innerText.trim()) || b.getAttribute('aria-label') === "Files"); b?.click(); return Boolean(b); })()`);
      }
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-surface="files"] button[aria-label="Gallery view"]'))`), "the Files panel", 15);
      await click('[data-surface="files"] button[aria-label="Gallery view"]');
      await until(() => js<boolean>(`document.querySelectorAll('[data-surface="files"] .grid > div').length >= 8`), "the gallery", 20);
      await sleep(1200);
      const kinds = await js<{ pictures: number; posters: number; words: string[] }>(`(() => { const s = document.querySelector('[data-surface="files"]'); return { pictures: s.querySelectorAll('.grid img').length, posters: s.querySelectorAll('.grid video').length, words: [...s.querySelectorAll('.aspect-video')].map((t) => t.innerText.trim()).filter(Boolean) }; })()`);
      await shot(`${label}-14-perry-files-panel`);
      await click('[data-chat-panel-toggle]');
      if (kinds.words.length || !kinds.pictures || !kinds.posters) throw new Error(JSON.stringify(kinds));
      return kinds;
    });
    await step(`${label}-library-viewer`, async () => {
      await browser.send("Page.navigate", { url: `${BASE}/library` });
      await until(() => js<boolean>(`document.querySelectorAll('[data-view="gallery"] button[aria-label^="Preview "]').length >= 9`), "the Library", 30);
      await sleep(800);
      await click('[data-view="gallery"] button[aria-label="Preview sunset.jpg"]');
      await until(() => js<boolean>(`Boolean(document.querySelector('[data-media-viewer] img')?.complete)`), "the Library viewer", 10);
      const count = await js<string>(`document.querySelector('[data-viewer-count]')?.innerText ?? ""`);
      await shot(`${label}-7-library-viewer`);
      await press("Escape");
      await sleep(300);
      return count;
    });
  }
  if (!BEFORE) await step("noListenerOrDialogLeft", async () => {
    await view(false, false);
    await openChat();
    await js(`document.querySelector('[data-collage]').scrollIntoView({ block: "center" }), true`);
    const metrics = async () => {
      await browser.send("HeapProfiler.collectGarbage", {});
      const { metrics } = await browser.send("Performance.getMetrics", {}) as { metrics: Array<{ name: string; value: number }> };
      const pick = (name: string) => metrics.find((m) => m.name === name)?.value ?? 0;
      return { heapMB: +(pick("JSHeapUsedSize") / 1048576).toFixed(2), nodes: pick("Nodes"), listeners: pick("JSEventListeners"), dialogs: await js<number>(`document.querySelectorAll('[role="dialog"]').length`) };
    };
    await browser.send("Performance.enable", {});
    const firstLoad = await js<Record<string, number>>(`(async () => { const t = performance.now(); const at = {}; document.querySelector('[data-collage] button').click();
      while (!document.querySelector('[data-media-viewer] img')?.complete) { if (!at.dialog && document.querySelector('[data-media-viewer]')) at.dialog = Math.round(performance.now() - t); if (!at.img && document.querySelector('[data-media-viewer] img')) at.img = Math.round(performance.now() - t); await new Promise((r) => setTimeout(r, 2)); }
      at.complete = Math.round(performance.now() - t); at.resources = performance.getEntriesByType("resource").filter((e) => e.startTime > t - 1).map((e) => e.name.split("/").pop() + ":" + Math.round(e.duration)).join(" "); return at; })()`);
    await press("Escape");
    await until(async () => !(await viewerOpen()), "closed", 5);
    await sleep(500);
    const start = await metrics();
    const before = await keydownListeners();
    const opens: number[] = [];
    let mid = start;
    for (let i = 0; i < 60; i++) {
      if (i === 30) mid = await metrics();
      opens.push(await js<number>(`(async () => { const t = performance.now(); document.querySelector('[data-collage] button').click(); while (!document.querySelector('[data-media-viewer] img')?.complete) await new Promise((r) => setTimeout(r, 5)); return Math.round(performance.now() - t); })()`));
      for (let j = 0; j < 6; j++) await press("ArrowRight");
      await sleep(150);
      await press("Escape");
      await until(async () => !(await viewerOpen()), "closed", 5);
    }
    await sleep(800);
    const after = await keydownListeners();
    const end = await metrics();
    if (after > before) throw new Error(`keydown listeners ${before} → ${after}`);
    if (end.dialogs > start.dialogs) throw new Error(`dialogs ${start.dialogs} → ${end.dialogs}`);
    // Leak check: the second 30 open/walk/close cycles must not grow what the first 30 settled at.
    // The chat itself swings by ~200 nodes and ~30 listeners between samples (seen both up and down), so only growth past that counts.
    if (end.listeners > Math.max(start.listeners, mid.listeners) + 60 || end.nodes > Math.max(start.nodes, mid.nodes) + 400 || end.heapMB > mid.heapMB + 1) throw new Error(`grew: ${JSON.stringify({ start, mid, end })}`);
    const sorted = [...opens].sort((x, y) => x - y);
    return { firstOpenMs: firstLoad, openMsMedian: sorted[30], openMsMax: sorted[59], keydown: { before, after }, start, mid, end };
  });
} catch (error) {
  check("harness", false, String(error instanceof Error ? error.stack : error));
}
writeFileSync(join(OUT, BEFORE ? "result-before.json" : "result.json"), JSON.stringify({ ranAt: new Date().toISOString(), checks: app.checks, notes: app.notes }, (key, value) => key === "runnerLog" ? undefined : value, 2));
await app.finish();
rmSync(world, { recursive: true, force: true });
process.exit(0);
