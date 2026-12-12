/**
 * "Start taking notes" and "Stop taking notes" from Siri, Shortcuts or the Action button: they open
 * perry://intent/notes?do=start|stop, and this carries the word to the recording screen (src/app/(paired)/meeting/record.tsx),
 * which owns the microphone. A Stop is only for a recording under way, so it goes stale after a few seconds; a Start
 * opens the screen unless one is already open. A Stop that arrives while the recording is still starting waits for it
 * to settle (then stops it, or is dropped if it failed).
 */
import { useEffect, useRef } from "react";

type Command = "start" | "stop";
/** The one command not yet taken (nothing keeps more than one, and nothing grows). */
let pending: { command: Command; at: number } | null = null;
let listener: (() => void) | null = null;
/** The record screen is open on a recording: another is not opened over it. */
let recordingOpen = false;
/** A Stop is for a recording under way, so it goes stale; a Start gets the time a cold launch takes (fonts, session) before the screen mounts. */
const STOP_STALE_MS = 5_000;
const START_STALE_MS = 60_000;

/** For redirectSystemPath: where a notes link goes. `undefined`: not one. A Stop that starts the app has nothing to stop. */
export function routeNotesLink(path: string, initial: boolean): string | null | undefined {
  const match = /^\/?intent\/notes\/?\?(?:.*&)?do=(start|stop)(?:&|$)/.exec(path.replace(/^perry:\/\//, ""));
  if (!match) return undefined;
  const command = match[1] as Command;
  pending = { command, at: Date.now() };
  listener?.();
  if (command === "stop") { if (initial) pending = null; return initial ? "/" : null; }
  if (recordingOpen) return null;
  return "/meeting/record";
}

/** The record screen: takes the command that opened it or that arrives while it is open. */
export function useNotesCommands(recording: { phase: string; start: (title: string) => unknown; stop: () => unknown }, open: boolean) {
  const now = useRef(recording);
  useEffect(() => { now.current = recording; });
  useEffect(() => {
    recordingOpen = open;
    return () => { recordingOpen = false; };
  }, [open]);
  const { phase } = recording;
  // Again at each phase: a Stop kept while starting is taken once it has started (or dropped when it did not).
  useEffect(() => {
    const take = () => {
      const next = pending;
      if (!next) return;
      const { phase, start, stop } = now.current;
      // Starting asks for the microphone and the server: the Stop waits for it, however long that takes.
      if (next.command === "stop" && phase === "starting") return;
      pending = null;
      if (Date.now() - next.at > (next.command === "stop" ? STOP_STALE_MS : START_STALE_MS)) return;
      if (next.command === "start" && phase === "idle") void start("");
      if (next.command === "stop" && (phase === "recording" || phase === "paused")) void stop();
    };
    listener = take;
    take();
    return () => { if (listener === take) listener = null; };
  }, [phase]);
}
