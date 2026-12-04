/**
 * Voice notes (C9): hold the mic to record, release to send, slide left to
 * cancel. A short tap records hands-free instead, with Cancel and Send. The
 * file is named voice-note.m4a (voice-note.webm in a browser), which Perry
 * transcribes on its computer before the turn. A call or the app leaving the
 * screen stops the recording and keeps it in the message unsent (E38), as does
 * the 10-minute cap.
 */
import { RecordingPresets, requestRecordingPermissionsAsync, getRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, type RecordingOptions } from "expo-audio";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform, type GestureResponderEvent, type GestureResponderHandlers } from "react-native";
import { sizeOf, type LocalFile } from "./files";

export const VOICE_MAX_MS = 10 * 60_000;
const VOICE_MAX_BYTES = 25 * 1024 * 1024;
/** Shorter than this is a tap, which records hands-free. */
const TAP_MS = 300;
/** Shorter than this when released is nothing worth sending. */
const MIN_MS = 700;
const CANCEL_DX = 80;

const PRESET: RecordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  // Speech: mono at 64 kbit/s keeps 10 minutes near 5 MB.
  numberOfChannels: 1,
  bitRate: 64_000,
  web: { mimeType: "audio/webm", bitsPerSecond: 64_000 },
};

export type VoiceState =
  | { phase: "idle" }
  | { phase: "starting" }
  | { phase: "recording"; startedAt: number; handsFree: boolean; cancelling: boolean };

export function useVoiceNote({ onSend, onKeep, onProblem }: {
  /** Released or Send: the note goes out on its own. */
  onSend: (file: LocalFile) => void;
  /** Interrupted or at the cap: the note waits in the message, with why. */
  onKeep: (file: LocalFile, why: string) => void;
  /** Why it could not record, and whether the phone's Settings is where to fix it. */
  onProblem: (message: string, settings?: boolean) => void;
}) {
  const recorder = useAudioRecorder(PRESET);
  const [state, setState] = useState<VoiceState>({ phase: "idle" });
  /** `recording`: one is under way and not yet finished, so it is finished once, whatever ends it. */
  const live = useRef<{ pressedAt: number; startX: number; held: boolean; release?: "send" | "cancel" | "tap"; recording: boolean; mounted: boolean }>({ pressedAt: 0, startX: 0, held: false, recording: false, mounted: true });
  const handlers = useRef({ onSend, onKeep, onProblem });
  handlers.current = { onSend, onKeep, onProblem };

  const finish = useCallback(async (how: "send" | "keep" | "cancel", why = "") => {
    if (!live.current.recording) return;
    live.current.recording = false;
    const startedAt = state.phase === "recording" ? state.startedAt : Date.now();
    try {
      if (recorder.isRecording) await recorder.stop();
    } catch {
      // Stopped already (a cap or an interruption ends it natively).
    }
    if (live.current.mounted) setState({ phase: "idle" });
    const uri = recorder.uri;
    const duration = Date.now() - startedAt;
    if (how === "cancel" || !uri) return;
    if (how === "send" && duration < MIN_MS) return handlers.current.onProblem("Hold the mic to record a voice note, and release to send it.");
    const web = Platform.OS === "web";
    const file: LocalFile = { uri, name: web ? "voice-note.webm" : "voice-note.m4a", mime: web ? "audio/webm" : "audio/mp4", size: await sizeOf(uri), voice: true };
    if (file.size > VOICE_MAX_BYTES) return handlers.current.onProblem("That voice note is over 25 MB, more than Perry transcribes.");
    if (how === "keep") handlers.current.onKeep(file, why);
    else handlers.current.onSend(file);
  }, [recorder, state]);

  const start = useCallback(async () => {
    setState({ phase: "starting" });
    try {
      let permission = await getRecordingPermissionsAsync();
      // Asking shows the system's prompt, which ends this hold: the next one records.
      if (!permission.granted && permission.canAskAgain) {
        permission = await requestRecordingPermissionsAsync();
        live.current.held = false;
      }
      if (!permission.granted) {
        setState({ phase: "idle" });
        return handlers.current.onProblem("Perry can't use the microphone. Allow it in the phone's Settings → Perry, then hold the mic again.", true);
      }
      if (!live.current.held && live.current.release !== "tap") { setState({ phase: "idle" }); return; }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record({ forDuration: VOICE_MAX_MS / 1000 });
      live.current.recording = true;
      const handsFree = live.current.release === "tap";
      if (!live.current.mounted) return void recorder.stop().catch(() => {});
      setState({ phase: "recording", startedAt: Date.now(), handsFree, cancelling: false });
      // Released before recording began: that release counts now.
      if (!handsFree && !live.current.held && live.current.release) void finish(live.current.release === "cancel" ? "cancel" : "send");
    } catch (error) {
      setState({ phase: "idle" });
      handlers.current.onProblem(`Couldn't record: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [recorder, finish]);

  // A call, Siri or the app going to the background takes the microphone: what was said is kept, unsent.
  useEffect(() => {
    if (state.phase !== "recording") return;
    const subscription = AppState.addEventListener("change", (next) => { if (next !== "active") void finish("keep", "Recording stopped when Perry left the screen. Send it, or remove it."); });
    const cap = setTimeout(() => void finish("keep", "Recording stopped at 10 minutes, the longest a voice note can be."), Math.max(0, state.startedAt + VOICE_MAX_MS - Date.now()));
    const listener = recorder.addListener("recordingStatusUpdate", (status) => {
      if ((status.hasError || status.mediaServicesDidReset || status.isFinished) ) void finish("keep", "Recording was interrupted. Send what was recorded, or remove it.");
    });
    return () => { subscription.remove(); clearTimeout(cap); listener.remove(); };
  }, [state, recorder, finish]);

  // Leaving the chat mid-recording stops the microphone.
  useEffect(() => {
    live.current.mounted = true;
    return () => {
      live.current.mounted = false;
      if (recorder.isRecording) void recorder.stop().catch(() => {});
      void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    };
  }, [recorder]);

  const responder: GestureResponderHandlers = {
    onStartShouldSetResponder: () => true,
    onMoveShouldSetResponder: () => true,
    // A scroll does not take the hold away.
    onResponderTerminationRequest: () => false,
    onResponderGrant: (event: GestureResponderEvent) => {
      if (state.phase === "recording" && state.handsFree) return;
      live.current = { ...live.current, pressedAt: Date.now(), startX: event.nativeEvent.pageX, held: true, release: undefined };
      if (state.phase === "idle") void start();
    },
    onResponderMove: (event: GestureResponderEvent) => {
      if (state.phase !== "recording" || state.handsFree) return;
      const cancelling = live.current.startX - event.nativeEvent.pageX > CANCEL_DX;
      if (cancelling !== state.cancelling) setState({ ...state, cancelling });
    },
    onResponderRelease: (event: GestureResponderEvent) => {
      const run = live.current;
      if (!run.held) return;
      run.held = false;
      const slid = run.startX - event.nativeEvent.pageX > CANCEL_DX;
      run.release = slid ? "cancel" : Date.now() - run.pressedAt < TAP_MS ? "tap" : "send";
      if (state.phase !== "recording") return;
      if (run.release === "tap") setState({ ...state, handsFree: true, cancelling: false });
      else void finish(run.release === "cancel" ? "cancel" : "send");
    },
    onResponderTerminate: () => {
      live.current.held = false;
      if (state.phase === "recording" && !state.handsFree) void finish("keep", "Recording was interrupted. Send what was recorded, or remove it.");
    },
  };

  return {
    state,
    responder,
    send: () => void finish("send"),
    cancel: () => void finish("cancel"),
    /** For VoiceOver: start hands-free, as a tap does. */
    toggle: () => {
      if (state.phase === "recording") return void finish("send");
      live.current = { ...live.current, held: false, release: "tap" };
      void start();
    },
  };
}

