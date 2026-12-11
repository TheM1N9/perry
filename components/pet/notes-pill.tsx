"use client";

import type { ReactNode } from "react";
import { SquareIcon } from "lucide-react";
import { describe } from "@/convex/lib/shortcuts";
import { cn } from "@/lib/utils";
import { PetTip } from "./tip";
import type { ListeningState } from "./meetings";

/**
 * A notepad with a record dot: Take notes' own glyph, so it is never taken for
 * the composer's mic, which only dictates.
 */
export function NotesGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cn("size-4 shrink-0", className)}>
      <rect x="3.5" y="3" width="14" height="18" rx="2.5" />
      <path d="M7.5 8.5h6M7.5 12.5h3.5" />
      <circle cx="17.5" cy="17.5" r="4.2" className="fill-destructive stroke-background" />
    </svg>
  );
}

// The words show once the panel's header (its `head` container, which counts its content box: the panel less its border and padding, 306px at the least) is 320px wide.
const PILL = "inline-flex h-8 shrink-0 items-center rounded-full border text-xs font-medium whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/40";

/**
 * The one place to start and stop taking notes, in the panel's header beside
 * ⋯: "Take notes" until notes are being taken, then a solid red "● 12:04 · Stop"
 * (the timer opens the live notes). In a narrow panel the words go and the
 * glyph, the timer and a stop square stay; each button keeps its name.
 * `clock` is the running time, which writes itself (pet.tsx's Ticking).
 */
export function NotesPill({ state, clock, hotkey, onStart, onStop, onOpenNotes }: {
  state: ListeningState;
  clock: ReactNode;
  hotkey: string | null;
  onStart: () => void; onStop: () => void; onOpenNotes: () => void;
}) {
  const keys = hotkey ? describe(hotkey, /Mac/.test(navigator.platform)) : null;
  if (state.phase === "off") {
    return (
      <PetTip side="bottom" label={`Take notes${keys ? ` (${keys})` : ""}: records your mic and the computer's sound, then writes who said what, a summary and next steps.`}>
        <button type="button" aria-label="Take notes" aria-keyshortcuts={hotkey?.replace("CommandOrControl", "Control") ?? undefined} onClick={onStart}
          className={cn(PILL, "gap-1.5 bg-background px-2.5 text-foreground hover:border-destructive/50 hover:bg-destructive/5")}>
          <NotesGlyph />
          <span className="hidden @[320px]/head:inline">Take notes</span>
        </button>
      </PetTip>
    );
  }
  if (state.phase !== "listening") {
    const starting = state.phase === "starting";
    return (
      <PetTip side="bottom" label={starting ? "Cancel taking notes" : "Writing up your notes"}>
        <button type="button" aria-label={starting ? "Cancel taking notes" : "Writing up your notes"} disabled={!starting} onClick={onStop}
          className={cn(PILL, "gap-1.5 bg-background px-2.5 text-muted-foreground disabled:opacity-70")}>
          <NotesGlyph className="animate-pulse" />
          <span className="hidden @[320px]/head:inline">{starting ? "Starting…" : "Writing up…"}</span>
        </button>
      </PetTip>
    );
  }
  return (
    <span className={cn(PILL, "gap-0 overflow-hidden border-transparent bg-destructive text-background")} data-state="recording">
      <PetTip side="bottom" label={state.id ? "Open the live notes" : "Taking notes"}>
        <button type="button" aria-label="Open the live notes" disabled={!state.id} onClick={onOpenNotes}
          className="inline-flex h-full items-center gap-1.5 pr-1.5 pl-2.5 outline-none enabled:hover:bg-black/10 focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-background/70">
          <i aria-hidden className="size-2 rounded-full bg-current motion-safe:animate-pulse" />
          <span className="nums">{clock}</span>
        </button>
      </PetTip>
      <PetTip side="bottom" label={`Stop taking notes${keys ? ` (${keys})` : ""}`}>
        <button type="button" aria-label="Stop taking notes" onClick={onStop}
          className="inline-flex h-full items-center gap-1 pr-2.5 pl-1.5 outline-none hover:bg-black/10 focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-background/70">
          <span aria-hidden className="hidden @[320px]/head:inline">· Stop</span>
          <SquareIcon aria-hidden className="size-3 fill-current @[320px]/head:hidden" />
        </button>
      </PetTip>
    </span>
  );
}
