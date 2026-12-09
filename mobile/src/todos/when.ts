/** The edit sheet's date and time control, its three platform forms sharing these (when-field*.tsx). */
import type { Ref } from "react";
import { readTodo } from "@/lib/when";
import { endOfDay } from "./list";

export type WhenFieldProps = {
  readonly dueAt?: number;
  readonly disabled: boolean;
  /** A new time, or null for none. */
  readonly onChange: (dueAt: number | null) => void;
  /** Flush a pending wheel edit before deriving the repeat's time. */
  readonly flushRef?: Ref<() => number | undefined>;
};

/** A time given to a to-do that had none: the next whole hour today, or 9 tomorrow morning once it is late evening. */
export function firstTime(now: number): number {
  const at = new Date(now);
  at.setMinutes(0, 0, 0);
  at.setHours(at.getHours() + 1);
  if (at.getTime() >= endOfDay(now) - 2 * 3_600_000) {
    const morning = new Date(endOfDay(now));
    morning.setHours(9, 0, 0, 0);
    return morning.getTime();
  }
  return at.getTime();
}

/**
 * A time in words ("tomorrow 9am", "fri 3pm"), read by the same reader as "Add a to-do" (lib/when.ts): a stand-in
 * to-do around the words, which must leave nothing but the stand-in, so words that aren't a time aren't taken as one.
 */
export function readWhen(words: string, now: number): number | null {
  const read = readTodo(`it ${words}`, new Date(now));
  return read.title === "it" && read.dueAt !== undefined && !read.repeat ? read.dueAt : null;
}
