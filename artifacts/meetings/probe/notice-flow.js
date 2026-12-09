import assert from "node:assert/strict";
import { BrowserWindow, ipcMain, nativeTheme, screen } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { meetingNotice, recordingTrayIcon } from "../../../pet/meeting-notice.js";
import { noticeCalls } from "../../../pet/notice-calls.js";
import { inPage } from "./in-page.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A read that never answers (a page that stopped running) fails the wait like a wrong answer does, instead of hanging the run. */
const waitFor = async (read) => {
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, until - Date.now()), undefined); });
    const value = await Promise.race([read(), late]).finally(() => clearTimeout(timer));
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Meeting prompt did not reach the expected state.");
};
/** Every other wait on the window is bounded too, so a step that never answers fails with its name. */
const bounded = async (promise, what, ms = 5_000) => {
  let timer;
  const late = new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`No answer in ${ms} ms: ${what}`)), ms); });
  try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
};

export async function noticeFlow({ root, output, call, ears, report, save }) {
  // Where the flow is, saved as it goes: a run that stops part way says where.
  const step = (name) => { report.noticeStep = name; save(); };
  let result;
  let started = false;
  let finished = 0;
  let keptGoing = 0;
  let forgot = 0;
  const holds = [];
  const reactions = [];
  const discarded = [];
  const opened = [];
  let stopProbe;
  let foreign;
  const count = ipcMain.listenerCount("meeting-notice:action");
  const notice = meetingNotice({ here: join(root, "pet"),
    start: async (ask) => { started = true; result = await ears.start(ask); return result; },
    stop: () => { finished++; },
    keepGoing: () => { keptGoing++; }, holdEnding: (held) => { holds.push(held); }, forget: () => { forgot++; },
    discard: async (id) => { discarded.push(id); },
    react: (kind) => { reactions.push(kind); },
    dismiss: (eventId) => call("meetings:dismissUpcoming", { eventId }), open: (path) => { opened.push(path); },
  });
  try {
    const observed = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("The native call probe did not answer.")), 20_000);
      stopProbe = noticeCalls((state) => { clearTimeout(timeout); resolve(state); }, (issue) => {
        clearTimeout(timeout);
        report.callProbeFailure = issue;
        save();
        reject(new Error(`Native call probe failed: ${issue.message}; stdout=${issue.stdout}; stderr=${issue.stderr}`));
      });
    });
    stopProbe();
    report.callProbe = observed;
    report.callDetectionCoverage = observed.unavailable ? "permission-blocked" : "probe-answered";
    report.checks.nativeCallProbeAnswered = typeof observed.active === "boolean";
    const config = { paused: false, headsUp: true, notice: true, upcoming: [] };
    notice.configure(config);
    notice.call({ active: true, app: "Zoom" });
    const banner = await waitFor(() => BrowserWindow.getAllWindows().find((window) => window.getTitle() === "Perry meeting" && window.isVisible()));
    await waitFor(async () => banner.webContents.executeJavaScript("!document.querySelector('#pill').classList.contains('gone')"));
    report.checks.promptShowsWithoutFocus = !banner.isFocused();
    // Only the pill takes the pointer: the window round it lets clicks through to what is behind.
    report.checks.promptWindowFitsThePill = banner.getBounds().width <= 452 && banner.getBounds().height <= 92;
    if (typeof banner.isContentProtected === "function") report.checks.promptHiddenFromScreenShare = banner.isContentProtected();
    const title = await banner.webContents.executeJavaScript("document.querySelector('#title').textContent");
    assert.equal(title, "Zoom call");
    report.checks.petLooksUpAtTheQuestion = reactions.at(-1) === "ask";
    notice.configure({ ...config, paused: true });
    // The pill starts to leave at once; the window hides when its 200 ms exit is over.
    const leaving = await banner.webContents.executeJavaScript("document.querySelector('#pill').classList.contains('gone')");
    await sleep(400);
    report.checks.pauseHidesPrompt = leaving && !banner.isVisible();
    notice.configure(config);
    foreign = new BrowserWindow({ show: false });
    ipcMain.emit("meeting-notice:action", { sender: foreign.webContents }, "start", "call:1");
    report.checks.foreignRendererCannotStart = !started;
    foreign.destroy(); foreign = null;
    await banner.webContents.executeJavaScript("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))");
    await waitFor(() => !banner.isVisible());
    notice.configure(config);
    report.checks.dismissedCallStaysHidden = !banner.isVisible();
    notice.call({ active: false });
    notice.call({ active: true, app: "Zoom" });
    report.checks.nextCallCanPrompt = banner.isVisible();
    const text = (selector) => inPage(banner, (query) => document.querySelector(query)?.textContent ?? "", selector);
    const shown = (selector) => inPage(banner, (query) => Boolean(document.querySelector(query)) && !document.querySelector(query).hidden, selector);
    const click = (selector) => inPage(banner, (query) => { document.querySelector(query).click(); }, selector);
    const name = (selector) => inPage(banner, (query) => document.querySelector(query)?.dataset.name ?? "", selector);
    const pointer = (type) => inPage(banner, (kind) => document.querySelector("#pill").dispatchEvent(new MouseEvent(kind)), type);
    // Each state as the owner sees it, in light and dark, at this screen's scale (2x on a Mac, 1x on the Windows runner).
    const looks = join(dirname(output), "notice-states");
    mkdirSync(looks, { recursive: true });
    // capturePage never answers for a hidden window on Windows: a picture is taken only of a window on screen.
    const capture = (what) => {
      if (!banner.isVisible()) throw new Error(`The pill was not on screen for its picture: ${what}`);
      return bounded(banner.webContents.capturePage(), `capturePage for ${what}`);
    };
    const look = async (state) => {
      await sleep(450);
      for (const theme of ["light", "dark"]) {
        nativeTheme.themeSource = theme;
        await sleep(250);
        const image = await capture(`${state} (${theme})`);
        writeFileSync(join(looks, `${state}-${theme}@${screen.getPrimaryDisplay().scaleFactor}x.png`), image.toPNG());
      }
      nativeTheme.themeSource = "system";
    };
    await look("call-detected");
    // The close button, which works without the keyboard focus the prompt never takes.
    report.checks.promptHasCloseButton = await shown("#close");
    await click("#close");
    await waitFor(() => !banner.isVisible());
    report.checks.closeButtonDismisses = true;
    // A detected call asks for 20 s and then leaves the owner be; the pointer resting on it pauses that.
    notice.call({ active: false });
    notice.call({ active: true });
    await waitFor(async () => banner.isVisible() && await text("#title") === "On a call?");
    await look("on-a-call");
    await sleep(1_000);
    await pointer("mouseenter");
    await sleep(21_000);
    report.checks.callPromptWaitsUnderPointer = banner.isVisible();
    await pointer("mouseleave");
    const leftAt = Date.now();
    await waitFor(() => !banner.isVisible());
    report.checks.callPromptExpiresAfterPointerLeaves = Date.now() - leftAt >= 2_500;
    notice.call({ active: false });
    // Starting: Cancel works while audio connects.
    notice.listening({ phase: "starting", title: "Product planning", startedAt: Date.now() });
    await waitFor(async () => banner.isVisible() && await text("#primary") === "Cancel" && await name("#primary") === "stop" && await banner.webContents.executeJavaScript("!document.querySelector('#primary').disabled"));
    await look("starting");
    notice.listening({ phase: "starting", title: "Product planning", startedAt: Date.now(), progress: 0.42 });
    await waitFor(async () => await text("#title") === "Getting ready · 42%");
    await look("downloading");
    await click("#primary");
    await waitFor(() => finished === 1);
    report.checks.cancelWhileConnecting = true;
    notice.listening({ phase: "listening", title: "Product planning", startedAt: Date.now() - 65_000, speech: "Local transcription", mic: "live", system: "System audio needs permission." });
    await waitFor(async () => await name("#primary") === "stop" && await shown("[data-timer]"));
    report.checks.recordingReplacesPromptWithControls = banner.isVisible();
    report.checks.recordingTimerCounts = /^1:0\d$/.test(await text("[data-timer]"));
    // The problem shows at rest; resting the pointer opens the pill to say what it is.
    report.checks.recordingWarnsAtRest = await shown(".warn");
    await look("recording-mic-only");
    await pointer("mouseenter");
    await waitFor(async () => /Can't hear the other side/.test(await text("#detail")));
    report.checks.recordingShowsMicOnly = await text("#title") === "Product planning";
    await look("recording-open");
    await pointer("mouseleave");
    await waitFor(async () => !(await shown("#detail")));
    report.checks.recordingOpensOnHoverAndCloses = true;
    notice.listening({ phase: "listening", title: "Product planning", startedAt: Date.now() - 65_000, speech: "Local transcription", mic: "live", system: "live", level: 0.7 });
    await waitFor(async () => await shown(".meter"));
    await look("recording");
    writeFileSync(join(dirname(output), "recording-controls.png"), (await capture("recording-controls")).toPNG());
    writeFileSync(join(looks, "tray-recording.png"), recordingTrayIcon(join(root, "pet/icon.png")).toPNG({ scaleFactor: 2 }));
    await click("#primary");
    await waitFor(() => finished === 2);
    report.checks.recordingFinishAction = true;
    // The call ended: a countdown with Keep going and Stop now, paused under the pointer.
    notice.listening({ phase: "listening", id: "meeting-b", title: "Product planning", startedAt: Date.now() - 65_000, mic: "live", system: "live", endingAt: Date.now() + 12_000 });
    await waitFor(async () => await text("#title") === "Call ended" && await name("#primary") === "keep-going" && await shown("#secondary"));
    await waitFor(async () => /^Notes stop in \d+s$/.test(await text("#detail")));
    report.checks.callEndShowsCountdown = true;
    await look("call-ended");
    writeFileSync(join(dirname(output), "call-ended.png"), (await capture("call-ended")).toPNG());
    await pointer("mouseenter");
    await pointer("mouseleave");
    await waitFor(() => holds.length === 2);
    report.checks.callEndHoverHolds = holds[0] === true && holds[1] === false;
    await click("#primary");
    await waitFor(() => keptGoing === 1);
    // Long quiet asks the same way.
    notice.listening({ phase: "listening", id: "meeting-b", title: "Product planning", startedAt: Date.now() - 900_000, mic: "live", system: "live", endingAt: Date.now() + 28_000, ending: "quiet" });
    await waitFor(async () => await text("#title") === "Still in the meeting?");
    await waitFor(async () => /^Quiet 10 min · stops in \d+s$/.test(await text("#detail")));
    report.checks.quietAsksStillGoing = true;
    await look("still-in-the-meeting");
    notice.listening({ phase: "stopping", id: "meeting-b", title: "Product planning" });
    await waitFor(async () => await text("#title") === "Finishing transcript…");
    await look("finishing");
    notice.listening({ phase: "listening", id: "meeting-b", title: "Product planning", startedAt: Date.now() - 900_000, mic: "live", system: "live", endingAt: Date.now() + 28_000, ending: "quiet" });
    await waitFor(async () => await text("#title") === "Still in the meeting?");
    await click("#secondary");
    await waitFor(() => finished === 3);
    report.checks.callEndKeepGoingAndStopNow = true;
    // Too short to be a meeting: offered for throwing away.
    notice.listening({ phase: "off", ended: { id: "meeting-a", words: 3, at: Date.now() } });
    await waitFor(async () => banner.isVisible() && await text("#title") === "Started by mistake?");
    report.checks.mistakeSaysWords = /Only 3 words/.test(await text("#detail"));
    // The ring shows the 15 s before it keeps the recording, and holds still under the pointer.
    report.checks.mistakeCountsDown = await shown(".ring");
    await look("started-by-mistake");
    writeFileSync(join(dirname(output), "started-by-mistake.png"), (await capture("started-by-mistake")).toPNG());
    // Discard can be undone for a few seconds; only then does the meeting go.
    // As the real listener does, once told to forget: the offer is over either way.
    await click("#secondary");
    await waitFor(async () => await text("#title") === "Recording discarded" && forgot === 1);
    notice.listening({ phase: "off" });
    await look("discarded");
    report.checks.discardWaitsForUndo = discarded.length === 0;
    await click("#primary");
    await waitFor(() => !banner.isVisible());
    await sleep(6_500);
    report.checks.undoKeepsTheMeeting = discarded.length === 0;
    notice.listening({ phase: "off", ended: { id: "meeting-a", words: 3, at: Date.now() } });
    await waitFor(async () => banner.isVisible() && await text("#title") === "Started by mistake?");
    await click("#secondary");
    await waitFor(async () => await text("#title") === "Recording discarded" && forgot === 2);
    notice.listening({ phase: "off" });
    await click("#close");
    await waitFor(() => discarded.length === 1);
    report.checks.mistakeDiscardsThatMeeting = discarded[0] === "meeting-a";
    // A new recording during the Undo window must not hold up the discard, which the server refuses once it is old.
    notice.listening({ phase: "off", ended: { id: "meeting-c", words: 2, at: Date.now() } });
    await waitFor(async () => banner.isVisible() && await text("#title") === "Started by mistake?");
    await click("#secondary");
    await waitFor(async () => await text("#title") === "Recording discarded");
    notice.listening({ phase: "listening", id: "meeting-d", title: "Next call", startedAt: Date.now(), mic: "live", system: "live" });
    await waitFor(() => discarded.length === 2);
    report.checks.discardGoesThroughDuringTheNextRecording = discarded[1] === "meeting-c";
    notice.listening({ phase: "off" });
    notice.listening({ phase: "off" });
    await waitFor(() => !banner.isVisible());
    // Notes written: said only for a meeting this pet recorded (meeting-b, above), once.
    notice.written({ id: "meeting-elsewhere", title: "Another computer's call" });
    await sleep(300);
    report.checks.readyOnlyForOwnRecordings = !banner.isVisible();
    notice.written({ id: "meeting-b", title: "Product planning" });
    await waitFor(async () => banner.isVisible() && await text("#title") === "Notes ready");
    // Top centre, just under the menu bar, on the screen it came up on, with or without the pet.
    const at = banner.getBounds();
    const area = screen.getDisplayMatching(at).workArea;
    report.checks.pillSitsTopCentre = Math.abs(at.x + at.width / 2 - (area.x + area.width / 2)) <= 1 && at.y === area.y;
    report.checks.petNodsAtNotesReady = reactions.at(-1) === "ready";
    // Dragged, it goes where it is put; dropped near home, it goes back to the top centre. Each step waits for a frame,
    // as a real pointer's moves come; a window Chromium stops painting has none, so a frame that does not come in
    // 250 ms is counted (dragFramesMissed) and the drag goes on.
    const dragTo = (dx, dy) => inPage(banner, (x, y) => new Promise((done) => {
      const pill = document.querySelector("#pill");
      const at = (type, left, top) => pill.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, button: 0, screenX: left, screenY: top }));
      const frame = (next) => {
        let ran = false;
        const go = (late) => { if (ran) return; ran = true; if (late) window.dragFramesMissed = (window.dragFramesMissed ?? 0) + 1; next(); };
        requestAnimationFrame(() => go(false));
        setTimeout(() => go(true), 250);
      };
      at("pointerdown", 600, 30); at("pointermove", 606, 36);
      frame(() => { at("pointermove", 600 + x, 30 + y); frame(() => { at("pointerup", 600 + x, 30 + y); done(true); }); });
    }), dx, dy);
    step("drag");
    await dragTo(-200, 300);
    await waitFor(() => banner.getBounds().x === at.x - 200 && banner.getBounds().y === at.y + 300);
    report.checks.pillDrags = true;
    await dragTo(190, -290);
    await waitFor(() => banner.getBounds().x === at.x && banner.getBounds().y === at.y);
    report.checks.pillSnapsHome = true;
    await look("notes-ready");
    writeFileSync(join(dirname(output), "notes-ready.png"), (await capture("notes-ready")).toPNG());
    await click("#primary");
    await waitFor(() => opened.length === 1 && !banner.isVisible());
    report.checks.readyOpensNotes = opened[0] === "/meetings/meeting-b";
    notice.written({ id: "meeting-b", title: "Product planning" });
    await sleep(300);
    report.checks.readySaidOnce = !banner.isVisible();
    notice.call({ active: false });
    step("morphs");
    notice.configure(config);
    // The morphs, frame by frame as the window paints them, for review (notice-states/morph-*): while it is on screen,
    // since a pill that leaves hides its window 200 ms on.
    const film = async (label, change) => {
      const frames = join(looks, `morph-${label}`);
      mkdirSync(frames, { recursive: true });
      change();
      const from = Date.now();
      for (let frame = 0; Date.now() - from < 700 && banner.isVisible(); frame++) {
        let image;
        // A picture asked for just before the window hid may never come: then the film is over, not failed.
        try { image = await capture(`morph-${label} frame ${frame}`); } catch (error) { if (!banner.isVisible()) break; throw error; }
        writeFileSync(join(frames, `${String(frame).padStart(3, "0")}.png`), image.toPNG());
      }
    };
    await film("appear", () => notice.call({ active: true, app: "Zoom" }));
    await film("ask-to-starting", () => notice.listening({ phase: "starting", title: "Product planning" }));
    await film("starting-to-recording", () => notice.listening({ phase: "listening", id: "meeting-film", title: "Product planning", startedAt: Date.now(), mic: "live", system: "live", level: 0.6 }));
    await film("recording-to-call-ended", () => notice.listening({ phase: "listening", id: "meeting-film", title: "Product planning", startedAt: Date.now() - 60_000, mic: "live", system: "live", endingAt: Date.now() + 15_000, ending: "call" }));
    notice.call({ active: false });
    await film("dismiss", () => notice.listening({ phase: "off" }));
    await waitFor(() => !banner.isVisible());
    // Twenty questions asked and closed: no window, listener, timer-held layer or page node builds up.
    const counts = async () => ({ ipc: ipcMain.listenerCount("meeting-notice:action"), screen: screen.listenerCount("display-metrics-changed") + screen.listenerCount("display-removed"),
      windows: BrowserWindow.getAllWindows().length, nodes: await bounded(banner.webContents.executeJavaScript("document.getElementsByTagName('*').length"), "counting the page's nodes"),
      layers: await bounded(banner.webContents.executeJavaScript("document.querySelectorAll('.layer').length"), "counting the pill's layers") });
    step("close-after-morphs");
    // A notice config counts for 90 s, as the pet's page sends it again: on a slow runner the films outlast that.
    notice.configure(config);
    notice.call({ active: true, app: "Zoom" });
    await waitFor(() => banner.isVisible());
    await click("#close");
    await waitFor(() => !banner.isVisible());
    notice.call({ active: false });
    step("comes-back-where-put");
    // Put somewhere else, the next question comes up there.
    notice.call({ active: true, app: "Zoom" });
    await waitFor(() => banner.isVisible());
    const home = banner.getBounds();
    await dragTo(-240, 200);
    await waitFor(() => banner.getBounds().y === home.y + 200);
    await click("#close");
    await waitFor(() => !banner.isVisible());
    notice.call({ active: false });
    notice.call({ active: true, app: "Zoom" });
    await waitFor(() => banner.isVisible());
    report.checks.pillComesBackWhereItWasPut = banner.getBounds().x === home.x - 240 && banner.getBounds().y === home.y + 200;
    await dragTo(240, -200);
    await waitFor(() => banner.getBounds().y === home.y);
    await click("#close");
    await waitFor(() => !banner.isVisible());
    notice.call({ active: false });
    report.dragFramesMissed = await bounded(banner.webContents.executeJavaScript("window.dragFramesMissed ?? 0"), "reading the missed drag frames");
    step("twenty-cycles");
    notice.configure(config);
    const first = await counts();
    for (let cycle = 0; cycle < 20; cycle++) {
      notice.call({ active: true, app: "Zoom" });
      await waitFor(async () => banner.isVisible() && await text("#title") === "Zoom call");
      await pointer("mouseenter");
      await pointer("mouseleave");
      await click("#close");
      await waitFor(() => !banner.isVisible());
      notice.call({ active: false });
    }
    await sleep(400);
    const last = await counts();
    report.noticeCycles = { first, last };
    report.checks.noGrowthOverTwentyCycles = JSON.stringify(first) === JSON.stringify(last);
    step("calendar");
    const upcoming = (await call("meetings:pet", {})).upcoming;
    assert.ok(upcoming.length);
    notice.configure({ ...config, upcoming: [{ ...upcoming[0], title: "CI <b>calendar</b> meeting" }] });
    await waitFor(() => banner.isVisible());
    await waitFor(() => banner.webContents.executeJavaScript("document.querySelector('#title').textContent === 'CI <b>calendar</b> meeting'"));
    report.checks.calendarTitleIsText = await banner.webContents.executeJavaScript("document.querySelector('#title b') === null");
    await look("calendar");
    writeFileSync(join(dirname(output), "meeting-prompt.png"), (await capture("meeting-prompt")).toPNG());
    step("start-capture");
    // The actual click starts the production capture window, worker and backend meeting.
    await banner.webContents.executeJavaScript("document.querySelector('#primary').click()");
    await waitFor(() => result);
    await sleep(400); // the pill's exit
    report.checks.promptClickStartsCapture = started && result.phase === "listening" && !banner.isVisible();
    save();
    return result;
  } finally {
    stopProbe?.();
    foreign?.destroy();
    notice.dispose();
    report.checks.promptIpcReleased = ipcMain.listenerCount("meeting-notice:action") === count;
    report.checks.promptWindowReleased = !BrowserWindow.getAllWindows().some((window) => window.getTitle() === "Perry meeting");
    save();
  }
}
