// What the pet's page (components/pet/pet.tsx) may ask of its window, and nothing more.
const { contextBridge, ipcRenderer } = require("electron");

// Notes with words not yet saved, by note id (one each, the last to register wins): the window is about to close (pet/main.js), save them first.
const unsaved = new Map();
ipcRenderer.on("pet:flush-notes", () => {
  void Promise.allSettled([...unsaved.values()].map((flush) => flush())).then(() => ipcRenderer.send("pet:flush-notes-done"));
});

contextBridge.exposeInMainWorld("perryPet", {
  meetingControls: true,
  setNotesFlush: (id, flush) => {
    const key = String(id);
    unsaved.set(key, flush);
    return () => { if (unsaved.get(key) === flush) unsaved.delete(key); };
  },
  solid: (on) => ipcRenderer.send("pet:solid", Boolean(on)),
  // Asked a few times a second while the pointer is in his window and not on him (pet/main.js cursorWatch): where in the window it is. His page answers with solid(). Without a place (null), the pointer has gone from him and his window has stopped taking it.
  onProbe: (listener) => {
    const handler = (_event, x, y) => listener(x === null ? null : Number(x), y === null ? null : Number(y));
    ipcRenderer.on("pet:probe", handler);
    // A shell that asks nothing of a page from before keeps forwarding the pointer's moves to it; this page answers, so it need not.
    ipcRenderer.send("pet:probing", true);
    return () => { ipcRenderer.off("pet:probe", handler); ipcRenderer.send("pet:probing", false); };
  },
  // Whether his page has a bubble or panel to show: his window is the whole of it, or only his body (pet/main.js compactFrame).
  room: (on) => ipcRenderer.send("pet:room", Boolean(on)),
  moveTo: (x, y) => ipcRenderer.send("pet:move", Number(x), Number(y)),
  // A drag of him: where his body is in the window as it starts, and its end; whether he is over the circle that hides him.
  dragStart: (bodyX, bodyY) => ipcRenderer.send("pet:drag", "start", Number(bodyX), Number(bodyY)),
  dragEnd: () => ipcRenderer.send("pet:drag", "end"),
  // His panel's size, from its free corner: "start", "move" with the size asked for, "end"; "reset" for the size it started at. His window follows, and his place says what he made of it.
  resize: (phase, width, height) => ipcRenderer.send("pet:resize", String(phase), Number(width), Number(height)),
  onArmed: (listener) => {
    const handler = (_event, armed) => listener(Boolean(armed));
    ipcRenderer.on("pet:armed", handler);
    return () => ipcRenderer.off("pet:armed", handler);
  },
  // Where he stands in his window, now and each time that changes: how far up and left of its bottom-right corner, and whether his bubble opens below him.
  onPlace: (listener) => {
    const handler = (_event, place) => listener(place);
    ipcRenderer.on("pet:place", handler);
    void ipcRenderer.invoke("pet:place").then(listener, () => {});
    return () => ipcRenderer.off("pet:place", handler);
  },
  idleSeconds: () => ipcRenderer.invoke("pet:idle"),
  // What the computer is doing as it bears on him (locked, asleep, battery, heat, his power profile; pet/power.js): now, and each time it changes.
  power: () => ipcRenderer.invoke("pet:power"),
  onPower: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("pet:power", handler);
    return () => ipcRenderer.off("pet:power", handler);
  },
  // The Talk keys' standing (which keys, why not, whether holding works), each time holding to talk starts or stops working.
  onHotkeyState: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("pet:hotkey-state", handler);
    return () => ipcRenderer.off("pet:hotkey-state", handler);
  },
  openDashboard: (path) => ipcRenderer.send("pet:open", typeof path === "string" ? path : "/"),
  openInApp: (path) => ipcRenderer.invoke("pet:open-in-app", String(path)),
  reportRenderError: () => ipcRenderer.send("pet:render-error"),
  // Talking to him: the hotkey, which keys it is on and moving it; its start, stop and cancel; what the page recorded, as text; how the model's first download goes.
  hotkey: () => ipcRenderer.invoke("pet:hotkey"),
  setHotkey: (accelerator) => ipcRenderer.invoke("pet:set-hotkey", String(accelerator)),
  onVoice: (listener) => {
    const handler = (_event, type) => listener(type);
    ipcRenderer.on("pet:voice", handler);
    // A talk asked for while his window was being made is sent now that something listens.
    ipcRenderer.send("pet:voice-ready");
    return () => ipcRenderer.off("pet:voice", handler);
  },
  onVoiceProgress: (listener) => {
    const handler = (_event, progress) => listener(progress);
    ipcRenderer.on("pet:voice-progress", handler);
    return () => ipcRenderer.off("pet:voice-progress", handler);
  },
  warmVoice: () => ipcRenderer.send("pet:voice-warm"),
  transcribe: (samples, options) => ipcRenderer.invoke("pet:transcribe", samples, options),
  voiceDone: () => ipcRenderer.send("pet:voice-done"),
  // Showing him the screen: a picture of the window you are in and of the screen, from his chat's button (byOwner) or for Perry, or from the Look hotkey; and which keys that is on.
  desktopBatch: true,
  desktopSupport: {
    control: process.argv.includes("--perry-desktop-control"),
    namedWindow: process.argv.includes("--perry-named-window"),
  },
  // Older pet pages forward desktopSupport verbatim to a strict validator.
  desktopPoint: process.argv.includes("--perry-point"),
  desktop: (id) => ipcRenderer.invoke("pet:desktop", id),
  cancelDesktop: (id) => ipcRenderer.send("pet:cancel-desktop", id),
  look: (byOwner) => ipcRenderer.invoke("pet:look", byOwner === true),
  onLook: (listener) => {
    const handler = (_event, shot) => listener(shot);
    ipcRenderer.on("pet:look", handler);
    return () => ipcRenderer.off("pet:look", handler);
  },
  setLookHotkey: (accelerator) => ipcRenderer.invoke("pet:set-look-hotkey", String(accelerator)),
  meetingState: () => ipcRenderer.invoke("pet:meeting-state"),
  setMeetingSuggestions: (config) => ipcRenderer.send("pet:meeting-suggestions", config),
  startMeeting: (ask) => ipcRenderer.invoke("pet:meeting-start", ask),
  stopMeeting: () => ipcRenderer.invoke("pet:meeting-stop"),
  meetingWritten: (meeting) => ipcRenderer.send("pet:meeting-written", meeting),
  setLastHeard: (text) => ipcRenderer.send("pet:last-heard", String(text)),
  setMicrophone: (name) => ipcRenderer.send("pet:microphone", String(name)),
  setPasteHotkey: (accelerator) => ipcRenderer.invoke("pet:set-paste-hotkey", String(accelerator)),
  onPasted: (listener) => {
    const handler = (_event, how) => listener(how);
    ipcRenderer.on("pet:pasted", handler);
    return () => ipcRenderer.off("pet:pasted", handler);
  },
  show: () => ipcRenderer.send("pet:show"),
  setListenHotkey: (accelerator) => ipcRenderer.invoke("pet:set-listen-hotkey", String(accelerator)),
  onMeeting: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("pet:meeting", handler);
    return () => ipcRenderer.off("pet:meeting", handler);
  },
  onCallActive: (listener) => {
    const handler = (_event, active) => listener(active);
    ipcRenderer.on("pet:call-active", handler);
    return () => ipcRenderer.off("pet:call-active", handler);
  },
  onMeetingNotice: (listener) => {
    const handler = (_event, kind) => listener(kind);
    ipcRenderer.on("pet:meeting-notice", handler);
    return () => ipcRenderer.off("pet:meeting-notice", handler);
  },
});
