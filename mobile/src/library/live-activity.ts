/**
 * The recording on the lock screen and in the Dynamic Island (iPhone; modules/perry-live-activity, plugins/live-activity).
 * The system draws the clock itself, so Perry only says when it changes: it starts, it is paused or continued, and the
 * write-up begins ("Writing notes…", which stays a few seconds). The buttons on it come back as `onAction`. At most a
 * handful of calls in a whole meeting, none while it runs. Android's microphone service has its own notification already.
 */
import { requireOptionalNativeModule } from "expo";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";

type Native = {
  show(phase: "recording" | "paused" | "writing", startedAt: number, pausedAt: number | null): Promise<boolean>;
  end(afterSeconds: number): Promise<void>;
  addListener(event: "onAction", listener: (event: { action: string }) => void): { remove(): void };
};

// Absent on Android, in a browser, in Expo Go and in a build made before it.
const native = Platform.OS === "ios" ? requireOptionalNativeModule<Native>("PerryLiveActivity") : null;
/** How long "Writing notes…" stays after the recording ends. */
const WRITING_SECONDS = 6;

type Recording = { phase: string; elapsedMs: number; pause: () => unknown; resume: () => unknown; stop: () => unknown };

export function useRecordingActivity(recording: Recording) {
  const now = useRef(recording);
  useEffect(() => { now.current = recording; });
  const shown = useRef(false);
  const { phase } = recording;

  // The buttons on the activity.
  useEffect(() => {
    const subscription = native?.addListener("onAction", ({ action }) => {
      const { phase, pause, resume, stop } = now.current;
      if (action === "pause" && phase === "recording") void pause();
      else if (action === "resume" && phase === "paused") void resume();
      else if (action === "stop" && (phase === "recording" || phase === "paused")) void stop();
    });
    return () => subscription?.remove();
  }, []);

  useEffect(() => {
    if (!native) return;
    const at = Date.now();
    const since = at - now.current.elapsedMs;
    if (phase === "recording") shown.current = true, void native.show("recording", since, null).catch(() => {});
    else if (phase === "paused") shown.current = true, void native.show("paused", since, at).catch(() => {});
    else if (phase === "finishing") void native.show("writing", since, at).catch(() => {});
    else if (shown.current) {
      // Sent, or given up: what it last said stays a moment when the notes are being written, and goes at once otherwise.
      shown.current = false;
      void native.end(phase === "done" ? WRITING_SECONDS : 0).catch(() => {});
    }
  }, [phase]);

  // Closing the screen mid-recording ends the recording (record.ts), so the activity goes too.
  useEffect(() => () => {
    if (shown.current) void native?.end(0).catch(() => {});
  }, []);
}
