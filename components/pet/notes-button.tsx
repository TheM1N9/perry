"use client";

import type { ReactNode } from "react";
import { describe } from "@/convex/lib/shortcuts";
import { cn } from "@/lib/utils";
import { PetTip } from "./tip";
import type { ListeningState } from "./meetings";

/** A notepad: the Notes button's glyph. It has no record dot, because this button opens the notes page and does not record. */
export function NotesGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cn("size-4 shrink-0", className)}>
      <rect x="4.5" y="3" width="15" height="18" rx="2.5" />
      <path d="M8.5 8.5h7M8.5 12.5h4" />
    </svg>
  );
}

// The words show once the panel's header (its `head` container, which counts its content box: the panel less its border and padding, 306px at the least) is 320px wide.
const PILL = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border bg-background px-2.5 text-xs font-medium whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/40";

/**
 * The header's one Notes button. It opens the notes page (notes-page.tsx) and never starts listening: that is the round
 * red button there, or the Listen keys from anywhere. Notes are being taken: the same pill with a quiet red dot and
 * the time, which opens the page too. The page itself hides this button, so there is one stop control, not two.
 * `clock` is the running time, which writes itself (pet.tsx's Ticking).
 */
export function NotesButton({ state, clock, hotkey, onOpen }: {
  state: ListeningState;
  clock: ReactNode;
  hotkey: string | null;
  onOpen: () => void;
}) {
  const keys = hotkey ? describe(hotkey, /Mac/.test(navigator.platform)) : null;
  if (state.phase === "listening") {
    return (
      <PetTip side="bottom" label={`Taking notes: open them${keys ? ` (${keys} stops)` : ""}`}>
        <button type="button" aria-label="Taking notes: open the notes" onClick={onOpen} className={cn(PILL, "px-3 font-semibold")} data-state="recording">
          <i aria-hidden className="size-2 rounded-full bg-destructive motion-safe:animate-pulse" />
          <span className="nums">{clock}</span>
        </button>
      </PetTip>
    );
  }
  if (state.phase !== "off") {
    const starting = state.phase === "starting";
    return (
      <PetTip side="bottom" label={starting ? "Starting to listen" : "Writing up your notes"}>
        <button type="button" aria-label={starting ? "Starting to listen" : "Writing up your notes"} disabled className={cn(PILL, "text-muted-foreground")}>
          <NotesGlyph className="animate-pulse" />
          <span className="hidden @[320px]/head:inline">{starting ? "Starting…" : "Writing up…"}</span>
        </button>
      </PetTip>
    );
  }
  return (
    <PetTip side="bottom" label={`Your notes${keys ? ` (${keys} starts listening at once)` : ""}`}>
      <button type="button" aria-label="Notes" onClick={onOpen} className={cn(PILL, "hover:bg-accent")}>
        <NotesGlyph />
        <span className="hidden @[320px]/head:inline">Notes</span>
      </button>
    </PetTip>
  );
}
