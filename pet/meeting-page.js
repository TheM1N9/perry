/**
 * Hearing a call: the microphone (the owner) and what the computer plays (the
 * others on the call), cut where people pause into chunks for Whisper. This
 * runs in a hidden window of its own (listen.js), not his page, which is
 * replaced whenever it reloads. Nothing here is kept or played; closing the
 * window ends all of it.
 *
 * The microphone opens first and on its own: what the computer plays is asked
 * for afterwards (listenToComputer), so a refused or slow screen permission
 * never keeps the owner's own voice out. The microphone is taken raw, as his
 * dictation takes it (components/pet/voice.tsx): Chromium's echo canceller only
 * knows Chromium's own sound, its gain control moves the system's input volume
 * under the call app, and Whisper reads unprocessed speech best. A microphone
 * that goes (unplugged, a headset switching profile, the default changing) is
 * opened again; one that sends only silence is reported, not taken as quiet.
 */

(() => {
  const SAMPLE_RATE = 16_000;
  const BLOCK_MS = 100;
  /** As components/pet/voice.tsx has it: below this (-54 dBFS), nothing was said. */
  const SPEECH_FLOOR = 0.002;
  /** Below this, a block is digital silence: a muted, blocked or disconnected microphone, not a quiet room. */
  const DEAD_FLOOR = 1e-7;
  /** How far above the room's own hum a block must be to count as someone speaking. */
  const OVER_HUM = 3;
  /** A chunk ends at a pause of this many blocks, or a shorter one once it is long enough, or at the longest Whisper reads well. */
  const LONG_PAUSE = 12;
  const SHORT_PAUSE = 5;
  const ENOUGH = 50;
  const LONGEST = 250;
  /** Kept from before someone starts, so their first sound is in the chunk. */
  const LEAD_IN = 2;
  /** Fewer spoken blocks than this is a cough or a door. */
  const FEWEST_SPOKEN = 4;
  /** How often the window hears how much sound there has been. */
  const REPORT_MS = 1_000;
  /** Hold-to-talk's waveform (desktop/talk-preload.cjs): levels this often, where the page's bridge takes them. */
  const LEVEL_MS = 100;
  /** A microphone that went is tried again after these waits, then every last one. */
  const REOPEN_MS = [500, 1_000, 2_000, 5_000];
  /** No audio block for this long means the audio thread stalled: the context is woken again. */
  const STALL_MS = 3_000;
  /** What the computer plays has this long to start before the owner is told it didn't. */
  const SYSTEM_TIMEOUT_MS = 15_000;

  const bridge = window.perryMeeting;
  let context = null;
  let mixer = null;
  /** The microphone now: its stream, the node feeding the mixer, and which device it is. */
  let mic = null;
  let system = null;
  let stopSystemSound = null;
  let preferred = "";
  let stopped = false;
  let seq = 0;
  let heardAt = { mic: 0, system: 0 };
  /** When each source last sent anything but digital silence. */
  let signalAt = { mic: 0, system: 0 };
  let peak = { mic: 0, system: 0 };
  let level = { mic: 0, system: 0 };
  let lastBlockAt = 0;
  let reportTimer = 0;
  let levelTimer = 0;
  let reopenTimer = 0;
  let reopenTries = 0;
  let deviceTimer = 0;
  let clock = 0;
  /** Hold-to-talk (desktop/talk.js) keeps a shorter word than a call's chunks need: "yes" is one. */
  let fewestSpoken = FEWEST_SPOKEN;

  const rms = (samples) => {
    let squares = 0;
    for (const value of samples) squares += value * value;
    return Math.sqrt(squares / samples.length);
  };

  /** One voice's chunks: the blocks since it started speaking, until it pauses. */
  function chunker(source) {
    let open = null;
    let lead = [];
    let quiet = 0;
    let hum = 0.0005;

    const cut = () => {
      const blocks = open.blocks.slice(0, open.blocks.length - Math.min(Math.max(0, quiet - 2), open.blocks.length));
      if (open.spoken >= fewestSpoken && blocks.length) {
        const samples = new Float32Array(blocks.length * blocks[0].length);
        blocks.forEach((block, index) => samples.set(block, index * block.length));
        bridge.chunk({ seq: seq++, source, startMs: open.startMs, endMs: open.startMs + blocks.length * BLOCK_MS, samples });
      }
      open = null;
      quiet = 0;
      lead = [];
    };

    return {
      push(block, level, atMs) {
        // The hum follows a quiet room down at once, and up only slowly, so a long speech does not become it.
        hum = Math.min(hum * 1.005, Math.max(level, 1e-5));
        const spoken = level > Math.max(SPEECH_FLOOR, hum * OVER_HUM);
        if (!open) {
          if (!spoken) {
            lead.push(block);
            if (lead.length > LEAD_IN) lead.shift();
            return;
          }
          open = { blocks: lead, spoken: 0, startMs: atMs - lead.length * BLOCK_MS };
          lead = [];
        }
        open.blocks.push(block);
        if (spoken) {
          open.spoken += 1;
          quiet = 0;
        } else quiet += 1;
        const length = open.blocks.length;
        if (quiet >= LONG_PAUSE || (quiet >= SHORT_PAUSE && length >= ENOUGH) || length >= LONGEST) cut();
      },
      flush() { if (open) cut(); },
    };
  }

  const you = chunker("you");
  const them = chunker("them");

  function hear({ mic: micBlock, system: systemBlock }) {
    const atMs = clock;
    clock += BLOCK_MS;
    lastBlockAt = Date.now();
    const micLevel = rms(micBlock);
    const systemLevel = rms(systemBlock);
    you.push(micBlock, micLevel, atMs);
    them.push(systemBlock, systemLevel, atMs);
    const now = Date.now();
    if (micLevel > SPEECH_FLOOR) heardAt.mic = now;
    if (systemLevel > SPEECH_FLOOR) heardAt.system = now;
    if (micLevel > DEAD_FLOOR) signalAt.mic = now;
    if (systemLevel > DEAD_FLOOR) signalAt.system = now;
    peak.mic = Math.max(peak.mic, micLevel);
    peak.system = Math.max(peak.system, systemLevel);
    level.mic = Math.max(level.mic, micLevel);
    level.system = Math.max(level.system, systemLevel);
  }

  const says = (error) => `${error?.name ?? "Error"}: ${error?.message ?? error}`;

  /** The microphones this window can see, by name; names are what the pet's menu and the card share. */
  async function microphones() {
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    return devices.filter((device) => device.kind === "audioinput");
  }

  /** The device to open: the owner's chosen one while it is plugged in, otherwise the computer's default. */
  async function choose() {
    if (!preferred) return null;
    const match = (await microphones()).find((device) => device.deviceId !== "default" && device.deviceId !== "communications" && device.label === preferred);
    return match?.deviceId ?? null;
  }

  /** The name of the microphone a track is reading, as the system calls it ("Default - " left off). */
  const nameOf = (track) => {
    const label = (track?.label ?? "").replace(/^(Default|Communications) - /, "");
    // Linux names only "Default": say what it is.
    return !label || label === "Default" ? "Default microphone" : label;
  };

  async function openMic() {
    const deviceId = await choose();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    } });
    const [track] = stream.getAudioTracks();
    if (stopped || !context) {
      for (const each of stream.getTracks()) each.stop();
      throw new DOMException("Listening stopped.", "AbortError");
    }
    const node = context.createMediaStreamSource(stream);
    node.connect(mixer, 0, 0);
    const label = await defaultLabel();
    // Read after that wait: another open may have finished meanwhile, and its source is the one this replaces.
    const previous = mic;
    if (stopped) {
      drop({ stream, node, track });
      throw new DOMException("Listening stopped.", "AbortError");
    }
    mic = { stream, node, track, device: nameOf(track), chosen: Boolean(deviceId), defaultLabel: label };
    // The old one goes only once the new one is feeding the mixer, so a switch loses as little as it can.
    if (previous) drop(previous);
    track.addEventListener("ended", onMicEnded);
    track.addEventListener("mute", reportMic);
    track.addEventListener("unmute", reportMic);
    reopenTries = 0;
    return mic;
  }

  function drop(source) {
    source.track?.removeEventListener("ended", onMicEnded);
    source.track?.removeEventListener("mute", reportMic);
    source.track?.removeEventListener("unmute", reportMic);
    try { source.node.disconnect(); } catch { /* Already disconnected when its context closed. */ }
    for (const track of source.stream.getTracks()) track.stop();
  }

  async function defaultLabel() {
    return (await microphones()).find((device) => device.deviceId === "default")?.label ?? "";
  }

  const micStatus = () => mic ? { mic: mic.track.readyState === "live" ? "live" : "ended", device: mic.device, muted: mic.track.muted, fallback: Boolean(preferred) && !mic.chosen } : { mic: "off" };
  function reportMic() { if (!stopped) bridge.status(micStatus()); }

  /** The microphone went (unplugged, or the system took it back): open one again, the chosen one or the default. */
  function onMicEnded() {
    if (stopped || !mic) return;
    bridge.status({ mic: "reconnecting", device: mic.device });
    scheduleReopen();
  }

  function scheduleReopen() {
    clearTimeout(reopenTimer);
    const wait = REOPEN_MS[Math.min(reopenTries, REOPEN_MS.length - 1)];
    reopenTries += 1;
    reopenTimer = setTimeout(async () => {
      if (stopped) return;
      try {
        await openMic();
        reportMic();
      } catch (error) {
        if (stopped) return;
        bridge.status({ mic: "reconnecting", device: mic?.device, error: says(error) });
        scheduleReopen();
      }
    }, wait);
  }

  /**
   * A device came or went. Follow the computer's default when the owner chose none; go back to the chosen one when it
   * returns; and open another when the one in use is gone.
   */
  function onDeviceChange() {
    clearTimeout(deviceTimer);
    deviceTimer = setTimeout(async () => {
      if (stopped || !mic) return;
      const wanted = await choose();
      const usingDefault = !mic.chosen;
      const nowDefault = usingDefault ? await defaultLabel() : "";
      const gone = mic.track.readyState !== "live";
      const backToChosen = Boolean(wanted) && !mic.chosen;
      const defaultMoved = usingDefault && !wanted && nowDefault !== mic.defaultLabel;
      if (!gone && !backToChosen && !defaultMoved) return;
      try {
        await openMic();
        reportMic();
      } catch (error) {
        if (!stopped) { bridge.status({ mic: "reconnecting", device: mic?.device, error: says(error) }); scheduleReopen(); }
      }
    }, 500);
  }

  /** What the computer plays. The picture Chromium insists on comes with it, and goes at once. */
  const openSystem = async (mode) => {
    let timer = 0;
    let late = false;
    // The macOS tap asks for sound alone (no Screen Recording); Windows won't give sound without a picture.
    const capture = navigator.mediaDevices.getDisplayMedia(mode === "tap" ? { video: false, audio: true } : { video: true, audio: true });
    // One that arrives after the timeout is stopped, as nothing else would ever hold it.
    capture.then((stream) => { if (late) for (const track of stream.getTracks()) track.stop(); }, () => { /* The race below reports it. */ });
    const stream = await Promise.race([
      capture,
      new Promise((_, reject) => { timer = setTimeout(() => { late = true; reject(new DOMException("The computer's sound didn't start in time.", "TimeoutError")); }, SYSTEM_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timer));
    for (const track of stream.getVideoTracks()) {
      track.stop();
      stream.removeTrack(track);
    }
    if (stopped) {
      for (const track of stream.getTracks()) track.stop();
      throw new DOMException("Listening stopped.", "AbortError");
    }
    return stream;
  };

  window.perryListen = {
    /**
     * Open the microphone, and only that: the answer says whether it is open, which it is, and why not. The meter and
     * the reports start at once. `microphone` is the name of the one the owner chose, if any; `blocked`, that the
     * system has already said no, so asking again would only give silence.
     */
    async start({ microphone, blocked, shortest } = {}) {
      if (Number.isInteger(shortest) && shortest > 0) fewestSpoken = shortest;
      preferred = typeof microphone === "string" ? microphone : "";
      context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "playback" });
      await context.audioWorklet.addModule("meeting-worklet.js");
      mixer = new AudioWorkletNode(context, "perry-mixer", { numberOfInputs: 2, numberOfOutputs: 0 });
      mixer.port.onmessage = (event) => hear(event.data);
      // Linux: the pet reads the output's monitor and sends it here; the mixer takes it as the computer's sound.
      stopSystemSound = bridge.onSystemSound?.((samples) => mixer?.port.postMessage({ samples }));
      if (context.state === "suspended") await context.resume();
      const startedAt = Date.now();
      lastBlockAt = startedAt;
      reportTimer = window.setInterval(() => {
        if (Date.now() - lastBlockAt > STALL_MS && context?.state !== "closed") void context.resume().catch(() => {});
        bridge.status({ heard: { ...heardAt }, signal: { ...signalAt }, peak: { ...peak }, runningMs: Date.now() - startedAt, ...(mic ? { muted: mic.track.muted } : {}) });
        peak = { mic: 0, system: 0 };
      }, REPORT_MS);
      // Only hold-to-talk's page draws them; the meetings' pill has its own meter, from the per-second report.
      if (bridge.level) {
        levelTimer = window.setInterval(() => {
          bridge.level({ ...level });
          level = { mic: 0, system: 0 };
        }, LEVEL_MS);
      }
      navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
      if (blocked) return { mic: "NotAllowedError: The system blocks the microphone." };
      try {
        await openMic();
        return { mic: "live", device: mic.device, fallback: Boolean(preferred) && !mic.chosen };
      } catch (error) {
        // The chosen microphone is not there or will not open: the computer's default is better than nothing.
        if (preferred && !stopped) {
          const wanted = preferred;
          preferred = "";
          try {
            await openMic();
            preferred = wanted;
            return { mic: "live", device: mic.device, fallback: true };
          } catch { preferred = wanted; }
        }
        return { mic: says(error) };
      }
    },
    /** Open what the computer plays, once the microphone is going; the answer is how that went. */
    async listenToComputer() {
      const mode = bridge.loopback;
      if (mode !== "tap" && mode !== "display") return { system: "unsupported" };
      try {
        const stream = await openSystem(mode);
        const [track] = stream.getAudioTracks();
        // A Mac that has not allowed System Audio Recording gives a track already ended, which never says anything.
        if (!track || track.readyState === "ended") {
          for (const each of stream.getTracks()) each.stop();
          return { system: "no audio" };
        }
        const node = context.createMediaStreamSource(stream);
        node.connect(mixer, 0, 1);
        system = { stream, node, track };
        track.addEventListener("ended", () => { if (!stopped) bridge.status({ system: "ended" }); });
        return { system: "live" };
      } catch (error) { return { system: says(error) }; }
    },
    /** The microphones there are, and the one in use, for the card's menu. */
    async microphones() {
      const names = [...new Set((await microphones()).filter((device) => device.deviceId !== "default" && device.deviceId !== "communications" && device.label).map((device) => device.label))];
      return { names, current: mic?.device ?? null, preferred };
    },
    /** Switch to the microphone of this name ("" for the computer's default), now and for what follows. */
    async useMicrophone(name) {
      const before = preferred;
      preferred = typeof name === "string" ? name : "";
      try {
        await openMic();
        reportMic();
        return { mic: "live", device: mic.device };
      } catch (error) {
        // The one in use is still open: keep hearing it, and say why the other would not.
        preferred = before;
        return mic ? { mic: "live", device: mic.device, error: says(error) } : { mic: says(error) };
      }
    },
    /** Stop hearing, and hand over what was still being said. */
    async stop() {
      stopped = true;
      window.clearInterval(reportTimer);
      window.clearInterval(levelTimer);
      clearTimeout(reopenTimer);
      clearTimeout(deviceTimer);
      navigator.mediaDevices.removeEventListener("devicechange", onDeviceChange);
      stopSystemSound?.();
      stopSystemSound = null;
      if (mic) drop(mic);
      if (system) drop(system);
      mic = null;
      system = null;
      if (mixer) mixer.port.onmessage = null;
      await context?.close().catch(() => {});
      you.flush();
      them.flush();
      bridge.status({ closed: true });
    },
  };
})();
