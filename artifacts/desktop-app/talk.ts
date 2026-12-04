/**
 * Hold-to-talk's checks, run by run.ts: real key presses on the check's own
 * display (keys.py), speech from a recording in place of the microphone, and
 * real Whisper (the tiny model, to be light) writing it down.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { REPO, sleep, type perry } from "../engine-acp/harness";

/** Said in the recording: "And so, my fellow Americans, ask not what your country can do for you, …". */
const SAID = /country can do for you/i;
/** Long enough for all of the recording. */
const WHOLE_MS = 12_000;

type View = { phase: string; mode: string; target: string; text: string; detail: string; silent: boolean; progress: number | null; nudged: boolean; buttons: string[] } | null;

/** The running app, as run.ts launches it. */
type Desktop = {
  child: ChildProcess;
  /** Run in its main process, with `d` for the desktop app's inspect() and `electron`. */
  main: <T>(body: string) => Promise<T>;
  page: <T>(script: string) => Promise<T>;
  state: () => Promise<{ url: string } | null>;
  titles: () => Promise<string[]>;
  click: (label: string) => Promise<unknown>;
  close: () => Promise<unknown>;
  signedIn: () => Promise<unknown>;
  shot: (name: string) => Promise<void>;
  quit: () => Promise<unknown>;
};

type Host = {
  step: (name: string, run: () => Promise<unknown>) => Promise<void>;
  app: Awaited<ReturnType<typeof perry>>;
  outDir: string;
  key: string;
  /** The run's own temporary folder. */
  room: string;
  /** Processes still holding a Perry folder. */
  left: (home: string) => string;
  stopServer: () => Promise<void>;
  startServer: () => Promise<void>;
  launch: (env: Record<string, string>) => Promise<Desktop>;
  quitCurrent: () => Promise<void>;
  /** The app now running, so run.ts quits it if the run stops early. */
  use: (app: Desktop | null) => void;
};

export async function talkSteps(host: Host) {
  const { step, app, outDir, key, room, left } = host;
  const helper = spawn("python3", ["-I", join(REPO, "artifacts", "desktop-app", "keys.py")], { stdio: ["pipe", "pipe", "inherit"] });
  const answers: Array<{ done: (line: string) => void; fail: (error: Error) => void }> = [];
  createInterface({ input: helper.stdout! }).on("line", (line) => answers.shift()?.done(line));
  // A helper that stops (a missing libXtst, say) fails what it was asked rather than leaving the run waiting.
  let stopped: Error | null = null;
  const stop = (error: Error) => { stopped ??= error; for (const answer of answers.splice(0)) answer.fail(error); };
  helper.on("error", stop);
  helper.on("exit", (code, signal) => stop(new Error(`keys.py stopped (${signal ?? code})`)));
  const x = async (command: string, name: string) => {
    if (stopped) throw stopped;
    let timer: NodeJS.Timeout | undefined;
    const answered = new Promise<string>((done, fail) => {
      answers.push({ done, fail });
      timer = setTimeout(() => fail(new Error(`keys.py did not answer ${command} ${name}`)), 10_000);
    }).finally(() => clearTimeout(timer));
    helper.stdin!.write(`${command} ${name}\n`);
    assert.equal(await answered, "ok", `${command} ${name}`);
  };
  const COMBO = ["Control_L", "Alt_L", "space"];
  const press = async (keys = COMBO) => { for (const name of keys) await x("down", name); };
  const release = async (keys = COMBO) => { for (const name of [...keys].reverse()) await x("up", name); };
  const tap = async (name: string) => { await x("down", name); await sleep(60); await x("up", name); };

  // PERRY_E2E_MODELS keeps the downloaded models between runs; otherwise they go with the run's own folder.
  const env = { PERRY_PET_FAKE_KEYS: "", PERRY_VOICE_MODEL: "onnx-community/whisper-tiny", PERRY_MODELS_DIR: process.env.PERRY_E2E_MODELS ?? join(room, "speech-models") };
  const timings: Record<string, number> = {};
  let one!: Desktop;
  const start = async (more: Record<string, string> = {}) => {
    await host.quitCurrent();
    one = await host.launch({ ...env, ...more });
    host.use(one);
    await app.until(() => one.main<boolean>(`return d.status() === "connected" && Boolean(d.talk()?.spare() || d.talk()?.hotkey() === null);`), "connected, with talk ready", 60);
    await sleep(1_000);
  };

  const view = () => one.main<View>(`return d.talk()?.view() ?? null;`);
  const phase = async (wanted: string, seconds = 30) => {
    let seen: View = null;
    await app.until(async () => (seen = await view())?.phase === wanted, `the pill ${wanted}`, seconds)
      .catch((error: Error) => { throw new Error(`${error.message}; it shows ${JSON.stringify(seen)}`); });
    return seen!;
  };
  /** Faster than app.until, whose half seconds would hide how quick the pill is. */
  const soon = async (test: () => Promise<boolean>, what: string, ms = 20_000) => {
    const since = Date.now();
    while (!(await test())) {
      if (Date.now() - since > ms) throw new Error(`timed out: ${what}`);
      await sleep(20);
    }
    return Date.now() - since;
  };
  const gone = (seconds = 15) => app.until(async () => (await view()) === null, "the pill gone", seconds);
  const pill = <T = unknown>(script: string) => one.main<T>(`return await d.talk().pill().webContents.executeJavaScript(${JSON.stringify(script)});`);
  const shot = async (name: string) => {
    await sleep(250);
    const png = await one.main<string>(`return (await d.talk().pill().webContents.capturePage()).toPNG().toString("base64");`);
    writeFileSync(join(outDir, name), Buffer.from(png, "base64"));
  };
  const chats = () => app.call("dashboard:listChats", { key }) as Promise<Array<{ id: string; title: string }>>;
  const userMessages = async (chat: string) => (await app.messagesOf(chat)).filter((message) => message.role === "user").map((message) => message.text);
  const newChat = async (before: Array<{ id: string }>) => {
    const had = new Set(before.map((chat) => chat.id));
    const made = (await chats()).filter((chat) => !had.has(chat.id));
    assert.equal(made.length, 1, `one new chat, not ${made.length}`);
    return made[0].id;
  };
  const menu = () => one.titles();
  /** The page ready for the next time of talking, with its microphone stood in for. */
  const spare = (script: string) => one.main<unknown>(`return await d.talk().spare().webContents.executeJavaScript(${JSON.stringify(script)});`);
  const nothingSent = async (before: Array<{ id: string }>, chat?: { id: string; messages: string[] }) => {
    await sleep(3_000);
    assert.deepEqual((await chats()).map((c) => c.id).sort(), before.map((c) => c.id).sort(), "no new chat");
    if (chat) assert.deepEqual(await userMessages(chat.id), chat.messages, "nothing new in the chat");
  };

  await step("talkTrayAndHotkey", async () => {
    await start();
    await app.until(async () => (await menu()).includes("Talk to Perry (hold Ctrl+Alt+Space)"), "the talk item", 15);
    const inspected = await one.main<unknown>(`return { hotkey: d.talk().hotkey(), hold: d.talk().hold(), registered: electron.globalShortcut.isRegistered("Control+Alt+Space") };`);
    assert.deepEqual(inspected, { hotkey: "Control+Alt+Space", hold: null, registered: true });
    return await menu();
  });

  await step("talkHoldSpeakReleaseSendsToANewChat", async () => {
    const before = await chats();
    await one.close();
    const pressed = Date.now();
    await press();
    await soon(async () => (await view()) !== null, "the pill");
    timings.pressToPillMs = Date.now() - pressed;
    await soon(async () => (await view())?.phase === "listening", "listening");
    timings.pressToListeningMs = Date.now() - pressed;
    assert.equal((await view())!.mode, "hold");
    assert.equal(await one.main(`const w = d.talk().pill(); return w.isVisible() && !w.isFocused();`), true, "shown without taking focus");
    // The waveform moves with the speech.
    const bars = () => pill<string>(`[...document.querySelectorAll("#wave i")].map((bar) => bar.style.transform).join()`);
    await sleep(2_000);
    const first = await bars();
    await sleep(700);
    const second = await bars();
    assert.notEqual(first, second, "the waveform moved");
    assert.ok(Math.max(...[...second.matchAll(/scaleY\(([\d.]+)\)/g), ...first.matchAll(/scaleY\(([\d.]+)\)/g)].map((m) => Number(m[1]))) > 0.3, "the waveform shows the sound");
    await shot("talk-listening.png");
    const bounds = await one.main<unknown>(`return { pill: d.talk().pill().getBounds(), area: electron.screen.getPrimaryDisplay().workArea };`);
    await sleep(WHOLE_MS - (Date.now() - pressed));
    const released = Date.now();
    await release();
    await soon(async () => (await view())?.phase !== "listening", "stopped listening");
    if ((await view())?.phase === "transcribing") await shot("talk-transcribing.png");
    // The first time, the model is downloaded as well.
    await phase("sent", 240);
    timings.releaseToSentMs = Date.now() - released;
    const sent = (await view())!;
    await shot("talk-sent.png");
    const chat = await newChat(before);
    const messages = await userMessages(chat);
    assert.equal(messages.length, 1);
    assert.match(messages[0], SAID);
    assert.equal(sent.text, "Sent to a new chat");
    await gone();
    await app.until(() => one.main<boolean>(`return Boolean(d.talk().spare() && !d.talk().spare().isVisible());`), "the next page ready, hidden", 15);
    return { transcript: messages[0], timings: { ...timings }, bounds };
  });

  await step("talkGoesIntoTheOpenChat", async () => {
    const chat = await app.call("dashboard:createChat", { key }) as string;
    await app.call("dashboard:renameChat", { key, id: chat, title: "Open on screen" });
    await one.click("Open Perry");
    await app.until(async () => Boolean(await one.signedIn()), "the dashboard", 60);
    await one.main(`await d.window().loadURL(${JSON.stringify(`${app.BASE}/chat/${chat}`)}); return true;`);
    await app.until(async () => Boolean(await one.signedIn()), "the chat", 60);
    const before = await chats();
    await press();
    await phase("listening");
    await app.until(async () => (await view())?.target === "Open on screen", "the target named", 10);
    await sleep(500);
    await shot("talk-open-chat.png");
    await sleep(WHOLE_MS - 1_000);
    const released = Date.now();
    await release();
    await phase("sent", 120);
    timings.releaseToSentWarmMs = Date.now() - released;
    assert.equal((await view())!.text, "Sent to Open on screen");
    assert.match((await userMessages(chat))[0], SAID);
    assert.equal((await chats()).length, before.length, "no new chat");
    await app.until(() => one.page<boolean>(`document.body.innerText.toLowerCase().includes("country can do for you")`), "the words on screen", 30);
    await one.shot("talk-in-dashboard.png");
    await gone();
    await one.close();
    return { releaseToSentWarmMs: timings.releaseToSentWarmMs };
  });

  await step("talkTooShortIsIgnored", async () => {
    const before = await chats();
    await press();
    await sleep(120);
    await release();
    await gone(5);
    await nothingSent(before);
  });

  await step("talkEscCancels", async () => {
    const before = await chats();
    await press();
    await phase("listening");
    await sleep(2_500);
    await tap("Escape");
    await gone(5);
    await release();
    await nothingSent(before);
    assert.equal(await one.main(`return electron.globalShortcut.isRegistered("Escape");`), false, "Esc is given back");
  });

  await step("talkASecondPressWhileTranscribing", async () => {
    const before = await chats();
    await press();
    await phase("listening");
    await sleep(WHOLE_MS - 1_000);
    await release();
    await soon(async () => (await view())?.phase === "transcribing", "transcribing");
    const page = await one.main(`return d.talk().pill().id;`);
    await press();
    await soon(async () => Boolean((await view())?.nudged), "the pill saying it is busy", 2_000);
    await shot("talk-busy.png");
    await release();
    await phase("sent", 120);
    assert.equal(await one.main(`return d.talk().pill().id;`), page, "the same one went on");
    assert.equal((await userMessages(await newChat(before))).length, 1);
    await gone();
  });

  await step("talkTrayIsClickToTalk", async () => {
    const before = await chats();
    await one.click("Talk to Perry");
    const listening = await phase("listening");
    assert.equal(listening.mode, "toggle");
    assert.ok(listening.buttons.includes("send") && listening.buttons.includes("cancel"));
    await app.until(async () => (await menu()).includes("Send what you said"), "the tray's send item", 10);
    await sleep(WHOLE_MS - 2_000);
    await shot("talk-click-to-talk.png");
    await one.click("Send what you said");
    await phase("sent", 120);
    assert.match((await userMessages(await newChat(before)))[0], SAID);
    // The confirmation's Open shows where it went.
    const id = await one.main(`return d.talk().chatId();`);
    await pill(`document.getElementById("open").click(), true`);
    await app.until(async () => (await one.state())?.url === `${app.BASE}/chat/${id}`, "the chat it went to", 60);
    await one.close();
  });

  await step("talkPermissionDeniedSaysHowToFix", async () => {
    const before = await chats();
    await one.main(`electron.session.fromPartition("perry-talk").setPermissionRequestHandler((_c, _p, answer) => answer(false)); return true;`);
    await press();
    const error = await phase("error");
    await release();
    assert.match(error.text, /microphone was refused|microphone/i);
    assert.ok(error.buttons.includes("close") && !error.buttons.includes("retry"));
    await shot("talk-denied.png");
    await one.main(`electron.session.fromPartition("perry-talk").setPermissionRequestHandler(null); return true;`);
    await pill(`document.getElementById("close").click(), true`);
    await gone(5);
    await nothingSent(before);
    return error.text;
  });

  await step("talkNoMicrophoneSaysSo", async () => {
    const before = await chats();
    await spare(`navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Requested device not found", "NotFoundError")), true`);
    await one.click("Talk to Perry");
    const error = await phase("error");
    assert.match(error.text, /No microphone was found/);
    await shot("talk-no-microphone.png");
    await pill(`document.getElementById("close").click(), true`);
    await gone(5);
    await nothingSent(before);
    return error.text;
  });

  await step("talkASilentMicrophoneIsSaid", async () => {
    const before = await chats();
    // Digital silence, as a muted or blocked microphone sends.
    await spare(`navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream, true`);
    await press();
    await phase("listening");
    await app.until(async () => Boolean((await view())?.silent), "the pill saying no sound arrives", 10);
    await shot("talk-silent.png");
    await release();
    const error = await phase("error");
    assert.match(error.text, /only silence/);
    await pill(`document.getElementById("close").click(), true`);
    await nothingSent(before);
    return error.text;
  });

  await step("talkWordsAreKeptWhilePerryIsDown", async () => {
    const before = await chats();
    await press();
    await phase("listening");
    await host.stopServer();
    // However the checks below end, the server is back for the steps after.
    try {
      await sleep(2_000);
      await release();
      const error = await phase("error", 120);
      assert.match(error.text, /Perry isn't running/);
      assert.ok(error.buttons.includes("retry"));
      await shot("talk-retry.png");
    } finally {
      await host.startServer();
    }
    await pill(`document.getElementById("retry").click(), true`);
    await phase("sent", 120);
    const messages = await userMessages(await newChat(before));
    assert.equal(messages.length, 1);
    // The server was stopped a moment into the recording, so only that it was written and sent is looked at.
    assert.ok(messages[0].length > 3, messages[0]);
    await gone();
    return messages[0];
  });

  await step("talkHotkeyFollowsSettings", async () => {
    await app.until(() => one.main<boolean>(`return d.status() === "connected";`), "connected", 60);
    await app.call("dashboard:setShortcut", { key, id: "desktopTalk", accelerator: "Control+Alt+J" });
    try {
      await app.until(async () => (await menu()).includes("Talk to Perry (hold Ctrl+Alt+J)"), "the new keys", 30);
      await press();
      await sleep(600);
      assert.equal(await view(), null, "the old keys are given back");
      await release();
      await press(["Control_L", "Alt_L", "j"]);
      await phase("listening");
      await tap("Escape");
      await release(["Control_L", "Alt_L", "j"]);
      await gone(5);
      // Settings shows it, and says nothing of the pet for it.
      await one.click("Open Perry");
      await app.until(async () => Boolean(await one.signedIn()), "the dashboard", 60);
      await one.main(`await d.window().loadURL(${JSON.stringify(`${app.BASE}/settings/desktop-pet#shortcuts`)}); return true;`);
      await app.until(() => one.page<boolean>(`document.body.innerText.includes("Hold to talk (desktop app)")`), "the setting", 60);
      await one.page(`document.getElementById("shortcuts").scrollIntoView(), true`);
      await sleep(500);
      await one.shot("talk-settings.png");
      await one.close();
    } finally {
      await app.call("dashboard:setShortcut", { key, id: "desktopTalk", accelerator: null });
    }
    await app.until(async () => (await menu()).includes("Talk to Perry (hold Ctrl+Alt+Space)"), "the default again", 30);
  });

  await step("talkNothingPilesUp", async () => {
    const count = () => one.main<unknown>(`return { windows: electron.BrowserWindow.getAllWindows().length, ipc: ["talk:chunk", "talk:status", "talk:action", "talk:size"].map((c) => electron.ipcMain.listenerCount(c)).join(), processes: electron.app.getAppMetrics().filter((m) => m.type === "Tab").length };`);
    await sleep(2_000);
    const before = await count();
    for (let i = 0; i < 10; i++) {
      await one.click("Talk to Perry");
      await phase("listening");
      await one.click("Cancel talking");
      await gone(5);
    }
    await sleep(3_000);
    const after = await count();
    assert.deepEqual(after, before);
    return after;
  });

  await step("talkQuitMidRecordingTearsEverythingDown", async () => {
    await press();
    await phase("listening");
    await sleep(500);
    await one.quit();
    host.use(null);
    await release();
    await app.until(() => !left(app.home), "no process left", 15);
  });

  await step("talkTakenHotkeyFallsBack", async () => {
    await x("grab", "space");
    try {
      await start();
      await app.until(async () => (await menu()).includes("Ctrl+Alt+Space is taken: using Ctrl+Alt+;"), "saying it is taken", 15);
      assert.ok((await menu()).includes("Talk to Perry (hold Ctrl+Alt+;)"));
      await press(["Control_L", "Alt_L", "semicolon"]);
      await phase("listening");
      await tap("Escape");
      await release(["Control_L", "Alt_L", "semicolon"]);
      await gone(5);
      return await menu();
    } finally {
      await x("ungrab", "space");
    }
  });

  await step("talkOnWaylandTheTrayStandsIn", async () => {
    await start({ XDG_SESSION_TYPE: "wayland" });
    await app.until(async () => (await menu()).includes("No hotkey on Wayland: click Talk to Perry"), "saying so", 15);
    assert.ok((await menu()).includes("Talk to Perry"));
    assert.equal(await one.main(`return electron.globalShortcut.isRegistered("Control+Alt+Space");`), false);
    const before = await chats();
    await one.click("Talk to Perry");
    assert.equal((await phase("listening")).mode, "toggle");
    await sleep(WHOLE_MS - 3_000);
    // The pill's own tick sends too.
    await pill(`document.getElementById("send").click(), true`);
    await phase("sent", 240);
    assert.match((await userMessages(await newChat(before)))[0], /fellow Americans/i);
    await gone();
    return await menu();
  });

  await host.quitCurrent();
  helper.stdin!.end();
  helper.kill();
}
