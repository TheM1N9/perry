/**
 * The recording on the lock screen and in the Dynamic Island (iPhone; modules/perry-live-activity, plugins/live-activity), and
 * as an ongoing notification on Android (a promoted "Live Update" on Android 16, modules/perry-live-activity/android: it takes
 * over the notification of expo-audio's microphone service, so there is one). The system draws the clock itself, so Perry only
 * says when it changes: it starts, it is paused or continued, and the write-up begins ("Writing notes…", which stays a few
 * seconds). The buttons on it come back as `onAction`. At most a handful of calls in a whole meeting, none while it runs.
 */
import { requireOptionalNativeModule } from "expo";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { ensureNotifications } from "~/intents/notify";

type Native = {
  show(phase: "recording" | "paused" | "writing", startedAt: number, pausedAt: number | null): Promise<boolean>;
  end(afterSeconds: number): Promise<void>;
  addListener(event: "onAction", listener: (event: { action: string }) => void): { remove(): void };
};

// Absent in a browser, in Expo Go and in a build made before it.
const native = Platform.OS === "ios" || Platform.OS === "android" ? requireOptionalNativeModule<Native>("PerryLiveActivity") : null;
/** How long "Writing notes…" stays after the recording ends. */
const WRITING_SECONDS = 6;

type Recording = { phase: string; elapsedMs: number; rotations: number; elapsedNow: () => number; pause: () => unknown; resume: () => unknown; stop: () => unknown };

export function useRecordingActivity(recording: Recording) {
  const now = useRef(recording);
  useEffect(() => { now.current = recording; });
  const shown = useRef(false);
  /** "Writing notes…" was shown: a recording that ended without it has nothing to leave on the lock screen. */
  const wrote = useRef(false);
  /** The native calls one after another: they are Swift tasks that start in no set order, and an end must not pass the show before it. */
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const { phase, rotations } = recording;
  const queue = (job: () => Promise<unknown>) => { chain.current = chain.current.then(job).catch(() => {}); };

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
    // The time recorded by now, not as of the last tick: a Pause 400 ms after one must not show 400 ms less.
    const since = at - now.current.elapsedNow();
    if (phase === "recording" || phase === "paused") {
      shown.current = true;
      // Android needs the notification permission, which the recording's start (the app in front) is the time to ask for.
      queue(async () => { await ensureNotifications(); return native.show(phase, since, phase === "paused" ? at : null); });
    } else if (phase === "finishing") {
      wrote.current = true;
      queue(() => native.show("writing", since, at));
    } else if (shown.current) {
      // Sent, or given up: what it last said stays a moment when the notes are being written, and goes at once otherwise
      // (Perry closing the meeting itself skips the writing, and the activity would still show a running clock).
      const seconds = phase === "done" && wrote.current ? WRITING_SECONDS : 0;
      shown.current = false;
      wrote.current = false;
      queue(() => native.end(seconds));
    }
    // `rotations`: the clock is set again at each piece rotation (record.ts), which leaves its gap out of the time.
  }, [phase, rotations]);

  // Closing the screen mid-recording ends the recording (record.ts), so the activity goes too: after a show still under way.
  useEffect(() => () => {
    if (shown.current && native) queue(() => native.end(0));
  }, []);
}
