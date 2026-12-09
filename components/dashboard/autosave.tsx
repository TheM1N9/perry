"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorText } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * A text that saves itself, with no Save button: a short pause in typing
 * saves it, and so does leaving the field. Nothing typed is lost by leaving
 * the page either: an in-app link saves on the way out, and closing the tab
 * while a save is still to go asks first, as the browser does for any form.
 * It asks only until the server has the words, not while the page is still
 * fetching them back.
 *
 * `saved` is the text as the server has it, undefined while it is still
 * loading: a draft kept from an earlier visit is offered back only once it is
 * known to differ from it. The field shows it until it is
 * edited, and again once you leave the field with everything saved, so a
 * change made elsewhere (by Perry, or a restore) shows up. The server's
 * mutations here only write when the text differs, so saving the same words
 * twice is harmless; a save is skipped anyway when nothing changed since the
 * last one.
 */

export type SaveState = { status: "idle" | "editing" | "saving" | "saved" | "recovered" | "error"; error?: string };

/** How long typing must pause before it is saved. */
const PAUSE = 800;

/** Saves `text`: calls `written` as soon as the server has it, and resolves once the page shows it (useMutation's `onWritten`). */
export type AutosaveSave = (text: string, written: () => void) => Promise<unknown>;

export function useAutosave({ draftKey, saved, save, pause = PAUSE }: { draftKey: string; saved: string | undefined; save: AutosaveSave; pause?: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [state, setState] = useState<SaveState>({ status: "idle" });
  /** What still has to reach the server, or null when nothing does. */
  const pending = useRef<{ text: string; save: AutosaveSave; draftKey: string } | null>(null);
  /** The last text the server took, to skip a save that changes nothing. */
  const last = useRef(saved ?? "");
  /** The save on its way: `written` once the server has its words, while the page is still fetching them back. */
  const flight = useRef<{ done: Promise<boolean>; written: boolean } | null>(null);
  const timer = useRef<number>(undefined);
  const focused = useRef(false);
  const savedOnce = useRef(false);
  const mounted = useRef(true);
  const recovered = useRef(false);

  useEffect(() => {
    // Only against the server's text: a draft it already has (the tab was closed as it saved) is no draft.
    if (recovered.current || saved === undefined) return;
    recovered.current = true;
    if (pending.current !== null) return;
    try {
      const key = `perry.autosave.${draftKey}`;
      const text = sessionStorage.getItem(key);
      if (text === null) return;
      if (text.trim() === saved.trim()) { sessionStorage.removeItem(key); return; }
      last.current = saved;
      pending.current = { text, save, draftKey };
      setDraft(text);
      setState({ status: "recovered" });
    } catch { /* Storage may be unavailable; ordinary saves still work. */ }
  }, [draftKey, saved, save]);

  // A change from elsewhere: follow it, unless you are typing or a save is on its way.
  useEffect(() => {
    if (saved === undefined || pending.current !== null || flight.current) return;
    last.current = saved;
    if (!focused.current) setDraft(null);
  }, [saved]);

  const run = useCallback(async (): Promise<boolean> => {
    window.clearTimeout(timer.current);
    if (flight.current) {
      // One save at a time; the newest words go once this one lands.
      const ok = await flight.current.done;
      return !ok || pending.current === null ? ok : run();
    }
    const job = pending.current;
    if (job === null) return true;
    const { text } = job;
    const forget = () => {
      try {
        const key = `perry.autosave.${job.draftKey}`;
        if (sessionStorage.getItem(key) === text) sessionStorage.removeItem(key);
      } catch { /* Saving does not require browser storage. */ }
    };
    if (text.trim() === last.current.trim()) {
      pending.current = null;
      forget();
      if (mounted.current) setState((current) => current.status === "editing" || current.status === "error" || current.status === "recovered" ? { status: savedOnce.current ? "saved" : "idle" } : current);
      return true;
    }
    if (mounted.current) setState({ status: "saving" });
    const step = { done: Promise.resolve(false), written: false };
    // The server has the words: leaving loses nothing now, though the page has yet to fetch them back.
    const written = () => {
      if (step.written) return;
      step.written = true;
      last.current = text;
      savedOnce.current = true;
      forget();
      if (pending.current === job) pending.current = null;
    };
    step.done = Promise.resolve().then(() => job.save(text, written)).then(() => {
      written();
      return true;
    }, (cause: unknown) => {
      if (mounted.current) setState({ status: "error", error: errorText(cause) });
      return false;
    });
    flight.current = step;
    const ok = await step.done;
    flight.current = null;
    if (!ok) return false;
    if (pending.current !== null) return run();
    if (mounted.current) {
      setState({ status: "saved" });
      if (!focused.current) setDraft(null);
    }
    return true;
  }, []);

  const change = useCallback((text: string, { now = false } = {}) => {
    setDraft(text);
    pending.current = { text, save, draftKey };
    try { sessionStorage.setItem(`perry.autosave.${draftKey}`, text); } catch { /* The beforeunload guard still protects unsaved edits. */ }
    setState((current) => current.status === "error" ? current : { status: "editing" });
    window.clearTimeout(timer.current);
    if (now) void run();
    else timer.current = window.setTimeout(() => void run(), pause);
  }, [draftKey, pause, run, save]);

  /** Whether there are words the server does not have yet. */
  const unsaved = useCallback(() => pending.current !== null || (flight.current !== null && !flight.current.written), []);

  // Closing the tab with words still to save asks first, and saves them meanwhile.
  useEffect(() => {
    const leaving = (event: BeforeUnloadEvent) => {
      if (!unsaved()) return;
      void run();
      event.preventDefault();
    };
    window.addEventListener("beforeunload", leaving);
    return () => window.removeEventListener("beforeunload", leaving);
  }, [run, unsaved]);
  // Leaving by an in-app link unmounts the field: what is typed is saved on the way out.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(timer.current);
      if (!unsaved()) return;
      void run().then((ok) => { if (!ok) toast.error("Couldn't save what you typed. Return to the field and try again."); });
    };
  }, [run, unsaved]);

  return {
    /** What the field shows. */
    value: draft ?? saved ?? "",
    /** Typed: saved after a pause. With `now`, saved at once (a preset picked, say). */
    change,
    /** Save now: Ctrl+Enter, or Try again. Resolves to whether it saved. */
    flush: run,
    state,
    /** For the field: it follows the server unless focused, and saves when left. */
    field: {
      onFocus: () => { focused.current = true; },
      onBlur: () => {
        focused.current = false;
        void run().then((ok) => { if (mounted.current && ok && pending.current === null && !flight.current) setDraft(null); });
      },
    },
  };
}

/** Autosaves are quiet; show only guidance, recovered drafts or a failure that needs attention. */
export function SaveStatus({ state, onRetry, className, idle }: { state: SaveState; onRetry: () => void; className?: string; idle?: string }) {
  const attention = state.status === "recovered" || state.status === "error";
  if (!attention && !idle) return null;
  return (
    <p className={cn("min-h-5 text-xs text-muted-foreground", state.status === "error" && "text-destructive", className)} role={attention ? "status" : undefined} aria-live={attention ? "polite" : undefined} data-save={state.status}>
      {state.status === "recovered" ? <>Recovered an unsaved draft. <button type="button" className="font-medium underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50" onClick={onRetry}>Save draft</button></> : state.status === "error" ? (
        <>
          Couldn&apos;t save: {state.error}{" "}
          <button type="button" className="font-medium underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" onClick={onRetry}>Try again</button>
        </>
      ) : idle}
    </p>
  );
}
