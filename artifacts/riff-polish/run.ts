/**
 * Riff's model picker, dictation and ⌥M, end to end. See README.md.
 *   bun artifacts/riff-polish/run.ts <outDir> [--picker-only]
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openChat } from "../browser";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const outDir = process.argv[2];
if (!outDir) throw new Error("usage: bun artifacts/riff-polish/run.ts <outDir> [--picker-only]");
const pickerOnly = process.argv.includes("--picker-only") || process.platform !== "linux";
const ENV_FILE = join(REPO, ".env.local");
if (!pickerOnly && existsSync(ENV_FILE)) throw new Error("This checkout has a .env.local. Run the check in one without.");
mkdirSync(outDir, { recursive: true });

// The desktop room first: it moves HOME and the XDG folders into itself, for Perry too.
const room = pickerOnly ? null : await (await import("../desktop-app/room")).openRoom();
const scratch = room?.room ?? mkdtempSync(join(tmpdir(), "perry-riff-"));
if (!room) process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

// What the desktop app hears in place of a microphone: a public-domain recording of speech, pinned by checksum
// (as artifacts/one-app and artifacts/meetings use). Never this computer's microphone.
const SPEECH = { url: "https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav", sha256: "aa81c2552465568567e670f3823117e633900d16bd6202346a72f3c8464c74c8" };
const speechFile = join(scratch, "speech.wav");
// Whisper tiny, the smallest real model, and not downloaded yet: the check asks for it in the app, as the owner would.
const models = join(scratch, "speech-models");
mkdirSync(models, { recursive: true });

const app = await perry({
  name: "riff-polish", outDir, engine: "grok",
  env: { PERRY_VOICE_MODEL: "onnx-community/whisper-tiny", PERRY_MODELS_DIR: models, PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", GROQ_API_KEY: "" },
  runnerEnv: (home) => {
    const dir = join(home, "fake-grok");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "grok-signed-in"), "yes");
    return { PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, FAKE_ACP_HOME: dir, CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") };
  },
});
const { KEY, BASE, check, until, call, sql, rows } = app;
const PORT = new URL(BASE).port;
const step = async (name: string, run: () => Promise<unknown>) => {
  try { check(name, true, await run()); }
  catch (error) { check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500)); }
};

/**
 * The catalogue an owner with four engines signed in sees: the fake Grok the runner really drives, plus Claude,
 * Codex and Antigravity as another computer reported them. The long flat list the owner complained about.
 */
const CATALOGUE: Record<string, string[]> = {
  claude: ["Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Haiku 5.5", "Claude Fable 5.2", "Claude Opus 4.8", "Claude Sonnet 4.8", "Claude Haiku 4.8"],
  codex: ["GPT-5.5", "GPT-5.5 Codex", "GPT-5.5 Mini", "GPT-5.4", "GPT-5.4 Codex", "GPT-5.4 Mini"],
  antigravity: ["Gemini 3.5 Pro", "Gemini 3.5 Flash", "Gemini 3 Pro"],
};
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9.]+/g, "-");

let desktopApp: { quit: () => Promise<unknown> } | null = null;
let passed = false;
// Ctrl-C or a kill mid-run still takes the throwaway .env.local away; the finally below covers the rest.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { if (!pickerOnly) rmSync(ENV_FILE, { force: true }); process.exit(130); });
try {
  if (!pickerOnly) writeFileSync(ENV_FILE, `# written by artifacts/riff-polish/run.ts, deleted when it ends\nDASHBOARD_KEY=${KEY}\nPERRY_PORT=${PORT}\n`, { mode: 0o600 });
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "production server", 120);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "runner online with Grok", 120);
  await until(async () => (await call<{ models: Array<{ engine: string }> }>("models:options", { key: KEY })).models.some((model) => model.engine === "grok"), "Grok's models", 120);

  // The other computer: a second runner row whose engines are signed in, as it last reported them.
  const runner = rows("runners")[0];
  const grok = (runner.engines as Array<Record<string, unknown>>).find((engine) => engine.kind === "grok")!;
  const other = { ...runner, name: "Studio Mac", token: `riff-${Date.now()}`, lastSeenAt: Date.now() - 1_000,
    engines: Object.entries(CATALOGUE).map(([kind, names]) => ({ ...grok, kind, models: names.map((name, index) => ({ id: slug(name), name, isDefault: index === 0, efforts: ["low", "medium", "high"], defaultEffort: "medium" })) })) };
  delete (other as Partial<typeof other>)._id;
  const columns = sql<{ name: string }>(`SELECT name FROM pragma_table_info('doc_runners')`).map((column) => column.name);
  const id = `riffother${Date.now()}`;
  const values: Record<string, string | number> = { _id: id, doc: JSON.stringify(other) };
  for (const column of columns) if (!(column in values)) {
    const sample = sql<Record<string, string | number>>(`SELECT "${column}" FROM "doc_runners" LIMIT 1`)[0]?.[column];
    values[column] = typeof sample === "number" ? Date.now() : sample ?? "";
  }
  sql(`INSERT INTO "doc_runners" (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, columns.map((column) => values[column]));
  // Queries are shared for a moment (server/query-share.ts), so the new row shows on a later read.
  let options: { models: Array<{ id: string; name: string; engine: string }> } = { models: [] };
  await until(async () => {
    options = await call<typeof options>("models:options", { key: KEY });
    return new Set(options.models.map((model) => model.engine)).size === 4;
  }, "the other computer's models", 30).catch(() => { /* said by the check below */ });
  const allKeys = options.models.map((model) => `${model.engine}/${model.id}`).sort();
  check("catalogueHasFourEngines", new Set(options.models.map((model) => model.engine)).size === 4, { models: allKeys.length });

  const docId = await call<string>("notes:createLive", { key: KEY });
  const doc = rows("notes").find((note) => note._id === docId) as unknown as { liveChatId: string };

  /* ------------------------------- The picker, in a browser ------------------------------- */
  const browser = await openChat(BASE, KEY);
  const { evaluate, send } = browser;
  const shot = async (name: string) => {
    const image = await send("Page.captureScreenshot", { format: "png" }) as { data: string };
    writeFileSync(join(outDir, name), Buffer.from(image.data, "base64"));
  };
  /**
   * Runs `fn` in the page with `args`, as Playwright's page.evaluate(fn, arg) does: the function's own source and its
   * arguments as values, never code built from them.
   */
  const inPage = async <A extends unknown[], R>(fn: (...args: A) => R, ...args: A): Promise<Awaited<R>> => {
    const { result: global } = await send("Runtime.evaluate", { expression: "globalThis" }) as { result: { objectId: string } };
    const result = await send("Runtime.callFunctionOn", { functionDeclaration: fn.toString(), objectId: global.objectId,
      arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true }) as { result: { value: Awaited<R> }; exceptionDetails?: { text: string; exception?: { description?: string } } };
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = (selector: string, what: string, seconds = 30) => until(() => inPage((query: string) => Boolean(document.querySelector(query)), selector), what, seconds);
  const typeInto = async (selector: string, text: string) => {
    await inPage((query: string) => { const box = document.querySelector<HTMLInputElement>(query)!; box.focus(); box.select?.(); return true; }, selector);
    await send("Input.insertText", { text });
  };
  const key = async (key: string, code = key, modifiers = 0, extra: Record<string, unknown> = {}) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, modifiers, windowsVirtualKeyCode: key === "Enter" ? 13 : key === "ArrowDown" ? 40 : key === "Escape" ? 27 : 0, ...extra });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, modifiers });
  };
  const optionKeys = () => evaluate(`[...document.querySelectorAll('[data-model-menu] [role="option"]')].map((option) => option.dataset.model)`) as Promise<string[]>;

  await send("Page.navigate", { url: `${BASE}/live/${docId}` });
  await waitFor(`[data-riff-model-chip]`, "Riff's model chip", 60);

  await step("pickerOpensOnTheCurrentEngine", async () => {
    await evaluate(`document.querySelector('[data-riff-model-chip]').click(); true`);
    await waitFor(`[data-model-menu]`, "the model menu");
    await sleep(400);
    await shot("picker-desktop.png");
    const shown = await optionKeys();
    const tabs = await evaluate(`[...document.querySelectorAll('[data-model-tab]')].map((tab) => tab.dataset.modelTab + (tab.getAttribute('aria-selected') === 'true' ? '*' : ''))`) as string[];
    const height = await evaluate(`Math.round(document.querySelector('[data-riff-models]').getBoundingClientRect().height)`) as number;
    assert.ok(shown.every((item) => item.startsWith("grok/")), `opened on another engine: ${shown}`);
    assert.ok(tabs.includes("grok*"), `the current engine's tab isn't picked: ${tabs}`);
    assert.equal(tabs.length, 4, `one tab per engine: ${tabs}`);
    // The old flat list was every model of every engine in one column.
    assert.ok(height < 480, `the menu is ${height}px tall`);
    return { tabs, shown, height, oldFlatListRows: allKeys.length };
  });

  await step("searchFiltersAcrossEngines", async () => {
    await typeInto("[data-model-search]", "sonnet");
    await sleep(200);
    const found = await optionKeys();
    await shot("picker-search.png");
    assert.deepEqual(found.sort(), ["claude/claude-sonnet-4.8", "claude/claude-sonnet-5.5"]);
    // Words in any order, across the name and the engine.
    await typeInto("[data-model-search]", "mini 5.4");
    await sleep(200);
    assert.deepEqual(await optionKeys(), ["codex/gpt-5.4-mini"]);
    await typeInto("[data-model-search]", "zzz-no-such-model");
    await sleep(200);
    const empty = await evaluate(`document.querySelector('[data-model-list]').innerText`) as string;
    assert.match(empty, /No models match/);
    return { sonnet: found, empty };
  });

  await step("keyboardPicksAModel", async () => {
    await typeInto("[data-model-search]", "opus 5.5");
    await sleep(200);
    await key("ArrowDown", "ArrowDown");
    await key("ArrowUp", "ArrowUp");
    await key("Enter");
    await until(async () => (await app.getChat(doc.liveChatId)).model === "claude-opus-5.5", "the chat's model to be Opus 5.5", 20);
    const chat = await app.getChat(doc.liveChatId);
    assert.equal(chat.engine, "claude");
    // The first Escape clears the search, the menu stays.
    await key("Escape");
    assert.equal(await evaluate(`document.querySelector('[data-model-search]').value`), "");
    assert.ok(await evaluate(`Boolean(document.querySelector('[data-model-menu]'))`), "Escape with a search closed the menu");
    return { engine: chat.engine, model: chat.model };
  });

  await step("everyModelIsReachable", async () => {
    const seen = new Set<string>();
    const tabs = await evaluate(`[...document.querySelectorAll('[data-model-tab]')].map((tab) => tab.dataset.modelTab)`) as string[];
    for (const tab of tabs) {
      await inPage((name: string) => { [...document.querySelectorAll<HTMLElement>("[data-model-tab]")].find((button) => button.dataset.modelTab === name)!.click(); return true; }, tab);
      await sleep(150);
      for (const item of await optionKeys()) seen.add(item);
    }
    const byTabs = [...seen].sort();
    const bySearch: string[] = [];
    for (const model of options.models) {
      await typeInto("[data-model-search]", model.name);
      await sleep(80);
      if ((await optionKeys()).includes(`${model.engine}/${model.id}`)) bySearch.push(`${model.engine}/${model.id}`);
    }
    await typeInto("[data-model-search]", "");
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    assert.deepEqual(byTabs.filter((item) => item !== undefined), allKeys, "a model no tab shows");
    assert.deepEqual(bySearch.sort(), allKeys, "a model search does not find");
    return { models: allKeys.length, byTabs: byTabs.length, bySearch: bySearch.length };
  });

  await step("recentModelsComeFirst", async () => {
    await evaluate(`document.querySelector('[data-model-tab="antigravity"]').click(); true`);
    await sleep(150);
    await evaluate(`document.querySelector('[data-model="antigravity/gemini-3.5-flash"]').click(); true`);
    await until(async () => (await app.getChat(doc.liveChatId)).model === "gemini-3.5-flash", "Gemini Flash picked", 20);
    await key("Escape");
    await sleep(300);
    await evaluate(`document.querySelector('[data-riff-model-chip]').click(); true`);
    await waitFor(`[data-model-tab="recent"]`, "the Recent tab");
    await evaluate(`document.querySelector('[data-model-tab="recent"]').click(); true`);
    await sleep(200);
    const recent = await optionKeys();
    await shot("picker-recent.png");
    assert.deepEqual(recent.slice(0, 2), ["antigravity/gemini-3.5-flash", "claude/claude-opus-5.5"]);
    const effort = await evaluate(`[...document.querySelectorAll('[data-model-menu] [data-effort]')].map((item) => item.dataset.effort)`) as string[];
    assert.deepEqual(effort, ["default", "low", "medium", "high"], "the thinking levels moved");
    await key("Escape");
    return { recent, effort };
  });

  await step("phoneSheetFitsTheScreen", async () => {
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await send("Page.reload", {});
    await waitFor(`[data-riff-model-chip]`, "Riff's model chip on a phone", 60);
    await sleep(600);
    await evaluate(`document.querySelector('[data-riff-model-chip]').click(); true`);
    await waitFor(`[role="dialog"][data-riff-models] [data-model-menu]`, "the model sheet");
    await sleep(600);
    await shot("picker-phone.png");
    const fit = await evaluate(`(() => { const sheet = document.querySelector('[role="dialog"][data-riff-models]').getBoundingClientRect(); const menu = document.querySelector('[data-model-menu]');
      return { top: Math.round(sheet.top), height: Math.round(sheet.height), wide: menu.scrollWidth > menu.clientWidth + 1, focused: document.activeElement?.matches('[data-model-search]') ?? false,
        tab: Math.round(document.querySelector('[data-model-tab]').getBoundingClientRect().height), row: Math.round(document.querySelector('[data-model-menu] [role="option"]').getBoundingClientRect().height) }; })()`) as { top: number; height: number; wide: boolean; focused: boolean; tab: number; row: number };
    assert.ok(fit.height <= 844 * 0.8 + 1, `the sheet is ${fit.height}px of 844`);
    assert.equal(fit.wide, false, "the menu scrolls sideways");
    assert.equal(fit.focused, false, "the search took focus and raised the keyboard");
    assert.ok(fit.tab >= 44 && fit.row >= 44, `touch targets: tab ${fit.tab}px, row ${fit.row}px`);
    await send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    return fit;
  });

  await step("composerUsesTheSamePicker", async () => {
    const chat = await call<string>("dashboard:createChat", { key: KEY });
    await send("Page.navigate", { url: `${BASE}/chat/${chat}` });
    await waitFor(`[data-model-chip]`, "the composer's model chip", 60);
    const chip = await evaluate(`document.querySelector('[data-model-chip]').innerText`) as string;
    await evaluate(`document.querySelector('[data-model-chip]').click(); true`);
    await waitFor(`[data-model-menu]`, "the composer's model menu");
    await sleep(400);
    await shot("composer-picker.png");
    await evaluate(`document.querySelector('[data-model-tab="codex"]').click(); true`);
    await sleep(150);
    await evaluate(`document.querySelector('[data-model="codex/gpt-5.5"]').click(); true`);
    await until(async () => (await app.getChat(chat)).model === "gpt-5.5", "the composer's pick saved", 20);
    return { chip };
  });
  browser.close();

  /* --------------------------- Dictation, in the real desktop app --------------------------- */
  if (room) {
    const speech = Buffer.from(await (await fetch(SPEECH.url, { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
    assert.equal(createHash("sha256").update(speech).digest("hex"), SPEECH.sha256, "the speech sample changed");
    writeFileSync(speechFile, speech);
    const { desktopApps } = await import("../desktop-app/room");
    const { launch } = desktopApps(room, app, outDir);
    // The document's address goes in as the app's environment, so no script here is built from a value.
    const one = await launch([], { PERRY_PET_FAKE_MIC: speechFile, PERRY_E2E_RIFF_URL: `${BASE}/live/${docId}` });
    desktopApp = one;
    await until(() => one.main<boolean>(`return d.status() === "connected";`), "the app connected", 60);
    // Back to Grok, so the document's dictation reaches an engine this computer drives.
    await call("dashboard:setChatModel", { key: KEY, id: doc.liveChatId, engine: "grok", model: "grok-fake-fast" });
    await one.main(`await d.window().loadURL(process.env.PERRY_E2E_RIFF_URL); return true;`);
    await until(() => one.page<boolean>(`Boolean(document.querySelector('[data-riff-mic]:not(:disabled)'))`), "Riff's mic in the app", 60);
    const phase = () => one.page<string>(`document.querySelector('[data-riff-mic]').dataset.phase`);
    const altM = async () => {
      await one.main(`d.window().webContents.sendInputEvent({ type: "keyDown", keyCode: "M", modifiers: ["alt"] }); return true;`);
      await sleep(60);
      await one.main(`d.window().webContents.sendInputEvent({ type: "keyUp", keyCode: "M", modifiers: ["alt"] }); return true;`);
    };

    await step("theShortcutIsShownWhereItIsUsed", async () => {
      const hint = await one.page<string>(`document.querySelector('[data-riff-hotkey]').innerText.replace(/\\s+/g, " ")`);
      const aria = await one.page<string>(`document.querySelector('[data-riff-mic]').getAttribute('aria-keyshortcuts')`);
      // The pointer onto the mic, measured and moved in the app itself.
      await one.main(`const w = d.window();
        const box = await w.webContents.executeJavaScript("(() => { const r = document.querySelector('[data-riff-mic]').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()");
        w.focus(); w.webContents.sendInputEvent({ type: "mouseMove", x: box.x, y: box.y }); return true;`);
      await until(() => one.page<boolean>(`Boolean(document.querySelector('[data-riff-mic-tip]'))`), "the mic's tooltip", 10);
      await sleep(300);
      const tip = await one.page<string>(`document.querySelector('[data-riff-mic-tip]').innerText.replace(/\\s+/g, " ")`);
      await one.shot("mic-tooltip.png");
      await one.main(`d.window().webContents.sendInputEvent({ type: "mouseMove", x: 5, y: 300 }); return true;`);
      assert.equal(hint, "Dictate Alt+M");
      assert.equal(aria, "Alt+M");
      assert.match(tip, /^Dictate Alt\+M Hold to talk/);
      return { hint, aria, tip };
    });

    await step("theMissingModelIsOfferedInTheApp", async () => {
      await altM();
      await until(() => one.page<boolean>(`Boolean(document.querySelector('[data-riff-model-download]'))`), "the download offer", 20);
      const text = await one.page<string>(`document.querySelector('[data-riff-dock]').innerText`);
      await one.shot("model-missing.png");
      assert.match(text, /Dictation needs Perry's speech model/);
      assert.doesNotMatch(text, /perry |terminal|command/i);
      assert.equal(await phase(), "off", "it listened with no model to write the words down");
      await one.page(`document.querySelector('[data-riff-model-download]').click()`);
      let sawProgress = false;
      await until(async () => {
        sawProgress ||= await one.page<boolean>(`Boolean(document.querySelector('[data-riff-model-progress]'))`);
        if (sawProgress && !(await one.page<boolean>(`Boolean(document.querySelector('[data-riff-model-progress]'))`))) return true;
        return !sawProgress && existsSync(join(models, "onnx-community", "whisper-tiny", "onnx")) && !(await one.page<boolean>(`Boolean(document.querySelector('[data-riff-model-download], [data-riff-model-progress]'))`));
      }, "the speech model downloaded", 300);
      const files = readdirSync(join(models, "onnx-community", "whisper-tiny", "onnx"));
      // Ready only once the files are whole, not while they are still arriving.
      assert.ok(files.length >= 2 && files.every((name) => !name.includes(".tmp")), `ready with ${files}`);
      return { sawProgress, files };
    });

    await step("dictationWritesTheWordsAsYouTalk", async () => {
      await altM();
      await until(async () => (await phase()) === "listening", "listening", 20);
      const started = Date.now();
      let whileListening = false;
      let sawTranscribing = false;
      let firstWordsMs = 0;
      await until(async () => {
        const now = await one.page<{ ghost: string; phase: string; writing: boolean }>(`({ ghost: document.querySelector('[data-riff-ghost]')?.innerText ?? "", phase: document.querySelector('[data-riff-mic]').dataset.phase, writing: Boolean(document.querySelector('[data-part="writing"]')) })`);
        sawTranscribing ||= now.writing;
        if (!firstWordsMs && /fellow|americans|ask not/i.test(now.ghost)) { firstWordsMs = Date.now() - started; whileListening = now.phase === "listening"; }
        return /country/i.test(now.ghost) || (await app.messagesOf(doc.liveChatId)).some((message) => message.role === "user" && /country/i.test(message.text));
      }, "the speech's words in Riff", 120);
      await one.shot("dictation-words.png");
      await altM();
      await until(async () => (await phase()) === "off", "listening stopped by Alt+M", 20);
      await until(async () => (await app.messagesOf(doc.liveChatId)).some((message) => message.role === "user" && /New speech:[\s\S]*country/i.test(message.text)), "the words sent into the document's editing session", 60);
      const sent = (await app.messagesOf(doc.liveChatId)).filter((message) => message.role === "user").map((message) => message.text.split("New speech:\n")[1] ?? "").join(" ");
      assert.ok(whileListening, "the first words appeared only after listening stopped");
      // "And so my fellow Americans" ends 2.5 s into the recording: written down a few seconds later, not at the end.
      assert.ok(firstWordsMs < 8_000, `the first words took ${firstWordsMs} ms`);
      return { firstWordsMs, whileListening, sawTranscribing, sent: sent.trim().slice(0, 200) };
    });

    await step("macOptionMDoesNotTypeMicro", async () => {
      // What Chrome on a Mac sends for ⌥M: the key is "µ", the code is still KeyM.
      await one.page(`(() => { const editor = document.querySelector('[data-note-editor]'); editor.focus(); const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(range); return true; })()`);
      await one.main(`const w = d.window().webContents; if (!w.debugger.isAttached()) w.debugger.attach("1.3");
        await w.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "µ", code: "KeyM", text: "µ", unmodifiedText: "m", modifiers: 1, windowsVirtualKeyCode: 77 });
        await w.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "µ", code: "KeyM", modifiers: 1, windowsVirtualKeyCode: 77 }); return true;`);
      await until(async () => ["starting", "listening"].includes(await phase()), "⌥M starting dictation", 20);
      const typed = await one.page<string>(`document.querySelector('[data-note-editor]').innerText`);
      await altM();
      await until(async () => (await phase()) === "off", "⌥M stopping dictation", 20);
      assert.ok(!typed.includes("µ"), `the editor got a µ: ${typed}`);
      return { editor: typed.slice(0, 80) };
    });

    await step("aDeniedMicrophoneSaysWhatToDo", async () => {
      await until(() => one.page<boolean>(`!document.querySelector('[data-riff-mic]').dataset.writing`), "the last words written down", 60);
      await one.main(`const s = electron.session.fromPartition("persist:perry-desktop"); s.setPermissionRequestHandler((_c, _p, callback) => callback(false)); s.setPermissionCheckHandler(() => false); return true;`);
      await altM();
      await until(() => one.page<boolean>(`/can't use the microphone/.test(document.querySelector('[data-riff-dock]').innerText)`), "the denied-microphone message", 20);
      const text = await one.page<string>(`document.querySelector('[data-riff-dock]').innerText`);
      await one.shot("mic-denied.png");
      assert.equal(await phase(), "off");
      assert.match(text, /Allow|Turn on/);
      return { text: text.split("\n").find((line) => /microphone/.test(line)) };
    });
  }
  check("completed", true);
} catch (error) {
  check("completed", false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 2000));
} finally {
  if (desktopApp) await desktopApp.quit().catch(() => { /* the room's exit kills it */ });
  if (!pickerOnly) rmSync(ENV_FILE, { force: true });
  passed = await app.finish({ pickerOnly });
}
process.exit(passed ? 0 : 1);
