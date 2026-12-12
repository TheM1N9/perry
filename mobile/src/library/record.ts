/**
 * Recording a meeting on the phone (Library → Meetings → Record). The microphone only: iPhone and Android do not let
 * one app hear another's sound. A call put on speaker, or people in the room, are heard.
 *
 * A meeting can last an hour or more, so the recording is cut every PIECE_MS into files that are sent as they are made
 * (convex/meetings.ts startPhone → addPhonePiece → finishPhone); Perry writes each down as the words of the meeting
 * (convex/speech.ts phonePiece) and, when Stop is pressed and the last piece is written, makes the notes as for any
 * meeting. A piece that fails to send is tried again, so a poor connection delays the notes and does not lose them;
 * the app being killed keeps everything sent so far (the server closes a recording its phone stopped talking to).
 *
 * The recording goes on with the screen off or another app in front (expo-audio's background recording: the iPhone's
 * audio background mode, Android's microphone service). A call, Siri or an alarm takes the microphone: that ends the
 * piece, and the recording waits, paused, for the owner to continue.
 */
import { RecordingPresets, getRecordingPermissionsAsync, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, type RecordingOptions } from "expo-audio";
import * as Notifications from "expo-notifications";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { BackendError } from "@/client/backend";
import { useConvex } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { sizeOf, uploadFile, type LocalFile } from "~/chats/files";
import { usePerry } from "~/perry/provider";
import { skewMessage, UPDATE_PERRY_TO_RECORD } from "~/perry/skew";
import { haptic } from "~/ui/haptic";

/** Each file holds this much recording: short enough for a long meeting to be written down as it goes (and for Perry's local Whisper, which reads ten minutes at most). */
export const PIECE_MS = 8 * 60_000;
/** Perry is told the phone is still recording this often, and answers whether Stop was pressed on the computer. */
const ALIVE_MS = 45_000;
/** A piece that cannot be sent is tried again after these waits, and then every last one, until this many tries. */
const RETRY_MS = [2_000, 5_000, 15_000, 30_000];
const MOST_TRIES = 12;
/** Less than this of sound is a touch of the button, not a piece. */
const SHORTEST_MS = 1_000;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const PRESET: RecordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  // Speech: mono at 48 kbit/s keeps eight minutes near 3 MB.
  numberOfChannels: 1,
  bitRate: 48_000,
  web: { mimeType: "audio/webm", bitsPerSecond: 48_000 },
};

export type Recording =
  | { phase: "idle" }
  | { phase: "starting" }
  | { phase: "recording" | "paused" | "finishing" }
  | { phase: "done"; id: string };

type Piece = { piece: number; startMs: number; durationMs: number; file: LocalFile };

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
  const abort = () => { clearTimeout(timer); reject(signal.reason); };
  signal.addEventListener("abort", abort, { once: true });
});

export function useMeetingRecording() {
  const client = useConvex();
  const { key } = usePerry().session!.server;
  const recorder = useAudioRecorder(PRESET);
  const [phase, setPhase] = useState<Recording["phase"]>("idle");
  const [doneId, setDoneId] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  /** Pieces rotated so far: the Live Activity's clock is set again at each, for the gap the rotation leaves out of the time (library/live-activity.ts). */
  const [rotations, setRotations] = useState(0);
  const [sent, setSent] = useState(0);
  const [waiting, setWaiting] = useState(0);
  const [problem, setProblem] = useState<{ message: string; settings?: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [meetingId, setMeetingId] = useState<string | null>(null);
  /** Sends the notes typed during the recording; set by the notes box while it shows (library/notes.ts), awaited before the meeting is closed. */
  const sendNotes = useRef<(() => Promise<void>) | null>(null);

  /** Everything about the recording that is under way, read by timers and callbacks that outlive a render. */
  const run = useRef({
    id: null as Id<"meetings"> | null,
    phase: "idle" as Recording["phase"],
    /** Finished pieces' length, and how much of this one was recorded before the last pause. */
    doneMs: 0, pieceBase: 0, since: 0, piece: 0,
    /** A stop or rotation that is under way: the recorder's own "finished" is then expected. */
    busy: false,
    /** The rotation or interruption that holds `busy`, so Stop can wait for it instead of racing it. */
    work: null as Promise<void> | null,
    /** A file is being recorded (or is paused): it is stopped to be sent; and whether paused by the owner, who may carry on in it. */
    open: false, resumable: false,
    mounted: true,
    queue: [] as Piece[], draining: null as Promise<void> | null, failed: 0, sent: 0,
    abort: new AbortController(),
  });

  const pieceMs = () => run.current.pieceBase + (run.current.since ? Date.now() - run.current.since : 0);
  const totalMs = () => run.current.doneMs + pieceMs();
  const setPhaseNow = (next: Recording["phase"]) => { run.current.phase = next; if (run.current.mounted) setPhase(next); };

  /** One piece to Perry, sent again after a failure, then the next. */
  const drain = useCallback((): Promise<void> => {
    const state = run.current;
    if (state.draining) return state.draining;
    const work = (async () => {
      while (state.queue.length && !state.abort.signal.aborted) {
        const item = state.queue[0]!;
        if (state.mounted) setWaiting(state.queue.length);
        let delivered = false;
        for (let attempt = 0; attempt < MOST_TRIES && !state.abort.signal.aborted; attempt++) {
          try {
            const ticket = await client.mutation(api.dashboard.generateUploadUrl, { key });
            const uploaded = await uploadFile(client.resolve(ticket), item.file, state.abort.signal);
            if (uploaded.kind !== "ok") {
              // An address Perry no longer takes is asked for again; a refusal of the file itself is not.
              if (uploaded.kind === "expired") throw new BackendError(uploaded.error, 403);
              throw new BackendError(uploaded.error, uploaded.status);
            }
            const refused = await client.mutation(api.meetings.addPhonePiece, { key, id: state.id!, piece: item.piece, startMs: item.startMs, durationMs: item.durationMs, storageId: uploaded.storageId as Id<"_storage"> });
            // Perry kept none of it (the recording ended): asking again does not help.
            if (refused !== null) break;
            delivered = true;
            break;
          } catch (error) {
            if (state.abort.signal.aborted) return;
            // Perry saying no to the file (too big, recording ended) does not get better by asking again.
            if (error instanceof BackendError && error.status >= 400 && error.status < 500 && error.status !== 403 && error.status !== 429 && error.status !== 408) break;
            await pause(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]!, state.abort.signal).catch(() => {});
          }
        }
        state.queue.shift();
        if (delivered) state.sent += 1;
        else state.failed += 1;
        if (state.mounted) { setSent(state.sent); setWaiting(state.queue.length); }
      }
    })().finally(() => { state.draining = null; });
    state.draining = work;
    return work;
  }, [client, key]);

  /** The recorder's file as a piece to send; the recorder is left stopped. */
  const closePiece = useCallback(async (): Promise<void> => {
    const state = run.current;
    const length = pieceMs();
    const wasOpen = state.open;
    state.open = false;
    state.resumable = false;
    try { if (wasOpen) await recorder.stop(); } catch { /* Already ended: the system took the microphone. */ }
    const uri = wasOpen ? recorder.uri : null;
    const startMs = state.doneMs;
    state.doneMs += length;
    state.pieceBase = 0;
    state.since = 0;
    if (!uri || length < SHORTEST_MS || !state.id) return;
    const size = await sizeOf(uri);
    if (!size) return;
    if (size > MAX_FILE_BYTES) { state.failed += 1; return; }
    state.queue.push({ piece: state.piece, startMs, durationMs: length, file: { uri, name: "meeting.m4a", mime: "audio/mp4", size } });
    state.piece += 1;
    void drain();
  }, [recorder, drain]);

  const openRecorder = useCallback(async () => {
    await recorder.prepareToRecordAsync();
    recorder.record();
    Object.assign(run.current, { since: Date.now(), pieceBase: 0, open: true, resumable: false });
  }, [recorder]);

  /** The microphone was taken (a call, Siri) or failed: what was recorded is kept, and the owner continues when ready. */
  const interrupted = useCallback(async (why: string) => {
    const state = run.current;
    if (state.busy || state.phase !== "recording") return;
    state.busy = true;
    const work = (async () => {
      try {
        haptic.warning();
        await closePiece();
        setPhaseNow("paused");
        if (state.mounted) setNotice(why);
      } finally { state.busy = false; state.work = null; }
    })();
    state.work = work;
    await work;
  }, [closePiece]);

  const start = useCallback(async (title: string) => {
    const state = run.current;
    if (state.phase !== "idle") return;
    setProblem(null);
    setNotice(null);
    setPhaseNow("starting");
    try {
      let permission = await getRecordingPermissionsAsync();
      let prompted = false;
      if (!permission.granted && permission.canAskAgain) { prompted = true; permission = await requestRecordingPermissionsAsync(); }
      if (!permission.granted) {
        setPhaseNow("idle");
        return setProblem({ message: "Perry can't use the microphone. Allow it in the phone's Settings → Perry, then try again.", settings: true });
      }
      // Android 13+ hides the notification a recording runs under until the app may post notifications, and that notification is
      // how the owner sees the phone is still listening with the screen off. Asked once, here; saying no still records.
      if (Platform.OS === "android") {
        const notifications = await Notifications.getPermissionsAsync().catch(() => null);
        if (notifications && !notifications.granted && notifications.canAskAgain) { prompted = true; await Notifications.requestPermissionsAsync().catch(() => {}); }
      }
      // The system's permission box takes the app to the background, and its connection to Perry is made again as it comes back:
      // a write sent in that moment is lost ("could not confirm"), and this one is not safe to send twice. Let the connection settle.
      if (prompted) await new Promise<void>((resolve) => setTimeout(resolve, 1500));
      // Felt first: while the phone is set to record, iOS keeps haptics quiet.
      haptic.rigid();
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, allowsBackgroundRecording: true });
      const meeting = await client.mutation(api.meetings.startPhone, { key, ...(title.trim() ? { title: title.trim() } : {}) });
      state.id = meeting.id;
      state.abort = new AbortController();
      Object.assign(state, { doneMs: 0, pieceBase: 0, since: 0, piece: 0, queue: [], failed: 0, sent: 0 });
      await openRecorder();
      if (!state.mounted) { void recorder.stop().catch(() => {}); void client.mutation(api.meetings.abandonPhone, { key, id: meeting.id }).catch(() => {}); return; }
      setSent(0); setWaiting(0); setElapsedMs(0);
      setMeetingId(meeting.id);
      setPhaseNow("recording");
    } catch (error) {
      if (state.id) void client.mutation(api.meetings.abandonPhone, { key, id: state.id }).catch(() => {});
      state.id = null;
      void setAudioModeAsync({ allowsRecording: false, allowsBackgroundRecording: false }).catch(() => {});
      setPhaseNow("idle");
      haptic.error();
      if (state.mounted) setProblem({ message: skewMessage(error, (e) => `Couldn't start recording: ${e instanceof Error ? e.message : String(e)}`, UPDATE_PERRY_TO_RECORD) });
    }
  }, [client, key, openRecorder, recorder]);

  const pauseRecording = useCallback(async () => {
    const state = run.current;
    // A piece being rotated (or the microphone being taken) finishes first: a Pause pressed then still pauses, as Stop does.
    while (state.work) await state.work.catch(() => {});
    if (state.phase !== "recording" || state.busy) return;
    haptic.medium();
    state.pieceBase = pieceMs();
    state.since = 0;
    try { recorder.pause(); state.resumable = true; } catch { /* Ended already: the status update says so. */ }
    setPhaseNow("paused");
  }, [recorder]);

  const resume = useCallback(async () => {
    const state = run.current;
    if (state.phase !== "paused" || state.busy) return;
    state.busy = true;
    const work = (async () => {
      try {
        haptic.light();
        setNotice(null);
        // A piece the system ended is begun again as a new one; a paused one carries on.
        if (state.open && state.resumable) { recorder.record(); state.since = Date.now(); state.resumable = false; }
        else await openRecorder();
        setPhaseNow("recording");
      } catch (error) {
        haptic.error();
        if (state.mounted) setProblem({ message: `Couldn't continue recording: ${error instanceof Error ? error.message : String(error)}` });
      } finally { state.busy = false; state.work = null; }
    })();
    // Continuing a paused file has no await, so the work can finish before it is assigned: cleared here as well.
    state.work = work;
    await work;
    if (state.work === work) state.work = null;
  }, [recorder, openRecorder]);

  /** Stop: the last piece sent, the meeting closed once Perry has written down every piece, and where to find it. */
  const stop = useCallback(async () => {
    const state = run.current;
    if (!state.id || (state.phase !== "recording" && state.phase !== "paused")) return;
    // A piece being rotated (or the microphone being taken) finishes first: Stop then closes whatever it left open.
    while (state.work) await state.work.catch(() => {});
    if (!state.id || (state.phase !== "recording" && state.phase !== "paused")) return;
    state.busy = true;
    haptic.medium();
    setPhaseNow("finishing");
    const id = state.id;
    let finished = false;
    try {
      await closePiece();
      await drain();
      if (state.abort.signal.aborted) return;
      if (state.sent === 0) {
        await client.mutation(api.meetings.abandonPhone, { key, id }).catch(() => {});
        state.id = null;
        setPhaseNow("idle");
        haptic.error();
        if (state.mounted) setProblem({ message: state.failed ? "The recording couldn't be sent to Perry. Check the connection and try again." : "Nothing was recorded." });
        return;
      }
      // The notes typed meanwhile reach Perry before the write-up begins; if they can't, they are kept and sent next time.
      await sendNotes.current?.().catch(() => {});
      await client.mutation(api.meetings.finishPhone, { key, id });
      state.id = null;
      finished = true;
      if (state.mounted) {
        if (state.failed) setNotice(`${state.failed === 1 ? "One part" : `${state.failed} parts`} of the recording couldn't be sent, so the notes may miss some of it.`);
        setDoneId(id);
        setPhaseNow("done");
      }
    } catch (error) {
      // Still recording as far as Perry knows: closed by itself after a few minutes with what it has.
      setPhaseNow("idle");
      haptic.error();
      if (state.mounted) setProblem({ message: `Couldn't finish the meeting: ${error instanceof Error ? error.message : String(error)}` });
    } finally {
      state.busy = false;
      // The write-up is under way: felt once the phone is out of recording mode, which is when iOS lets haptics through.
      void setAudioModeAsync({ allowsRecording: false, allowsBackgroundRecording: false }).catch(() => {}).then(() => { if (finished) haptic.success(); });
    }
  }, [client, key, closePiece, drain]);

  /** Throw it away: what was sent is deleted with the meeting. */
  const discard = useCallback(async () => {
    const state = run.current;
    const id = state.id;
    state.abort.abort();
    state.open = false;
    try { if (recorder.isRecording) await recorder.stop(); } catch { /* Ended already. */ }
    state.queue.length = 0;
    state.id = null;
    if (id) await client.mutation(api.meetings.remove, { key, id }).catch(() => {});
    void setAudioModeAsync({ allowsRecording: false, allowsBackgroundRecording: false }).catch(() => {});
    setPhaseNow("idle");
    setElapsedMs(0); setSent(0); setWaiting(0);
  }, [client, key, recorder]);

  /** Perry closed the meeting itself (the phone was out of contact for minutes): what it had is kept, so recording ends and the meeting is shown. */
  const closedByPerry = useCallback(async () => {
    const state = run.current;
    while (state.work) await state.work.catch(() => {});
    const id = state.id;
    if (!id || state.phase === "done") return;
    state.abort.abort();
    state.open = false;
    try { if (recorder.isRecording) await recorder.stop(); } catch { /* Ended already. */ }
    state.queue.length = 0;
    state.id = null;
    void setAudioModeAsync({ allowsRecording: false, allowsBackgroundRecording: false }).catch(() => {});
    if (!state.mounted) return;
    setDoneId(id);
    setPhaseNow("done");
  }, [recorder]);

  // The clock, the piece's end, and Perry told it is still going; each stops with the recording and with the screen.
  useEffect(() => {
    if (phase !== "recording" && phase !== "paused" && phase !== "finishing") return;
    const tick = setInterval(() => {
      const state = run.current;
      setElapsedMs(totalMs());
      if (state.phase === "recording" && !state.busy && pieceMs() >= PIECE_MS) {
        state.busy = true;
        state.work = (async () => {
          try { await closePiece(); await openRecorder(); if (state.mounted) setRotations((count) => count + 1); }
          catch (error) { haptic.error(); setPhaseNow("paused"); setNotice(`Recording stopped: ${error instanceof Error ? error.message : String(error)}`); }
          finally { state.busy = false; state.work = null; }
        })();
      }
    }, 500);
    const alive = setInterval(() => {
      const state = run.current;
      if (!state.id || state.phase === "finishing") return;
      void client.mutation(api.meetings.phoneAlive, { key, id: state.id }).then((answer) => {
        if (answer.gone) void discard();
        else if (answer.closed) void closedByPerry();
        else if (answer.stopAsked) void stop();
      }, () => { /* Offline for a moment: the next one tells. */ });
    }, ALIVE_MS);
    const status = recorder.addListener("recordingStatusUpdate", (update) => {
      if ((update.hasError || update.mediaServicesDidReset || update.isFinished) && !run.current.busy) void interrupted("The recording was interrupted, perhaps by a call. What was recorded is kept; continue when you're ready.");
    });
    return () => { clearInterval(tick); clearInterval(alive); status.remove(); };
  }, [phase, client, key, recorder, closePiece, openRecorder, interrupted, discard, closedByPerry, stop]);

  // Leaving the screen ends the recording: what was sent is written up by Perry, and the microphone is let go.
  useEffect(() => {
    const state = run.current;
    state.mounted = true;
    return () => {
      state.mounted = false;
      state.abort.abort();
      if (recorder.isRecording) void recorder.stop().catch(() => {});
      if (state.id && state.phase !== "idle" && state.phase !== "done") void client.mutation(api.meetings.finishPhone, { key, id: state.id }).catch(() => {});
      void setAudioModeAsync({ allowsRecording: false, allowsBackgroundRecording: false }).catch(() => {});
    };
  }, [recorder, client, key]);

  return {
    phase, elapsedMs, rotations, elapsedNow: totalMs, sent, waiting, problem, notice, doneId, meetingId, sendNotes,
    start, pause: pauseRecording, resume, stop, discard,
    dismissProblem: () => setProblem(null),
  };
}
