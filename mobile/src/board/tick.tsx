/**
 * Shared clocks on Perry's clock (E22): a one-second tick for live timers and a one-minute one for "Waiting 4 days".
 * Each runs while a focused screen reads it and stops when the last reader goes or its screen loses focus, so a
 * Board left open for days ticks only while it is seen. Also the words for times and durations rows share.
 */
import { useIsFocused } from "expo-router";
import { useSyncExternalStore } from "react";
import { dueLabel } from "@/lib/when";
import { serverNow } from "~/perry/clock";
import { AppText, type AppTextProps } from "~/t3/components/ui/AppText";

/**
 * A clock shared by everything on screen that reads it at the same pace: it runs while something listens and stops
 * with the last listener.
 */
function clock(everyMs: number) {
  let now = serverNow();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | null = null;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    // A screen coming back into focus subscribes again and reads the time now.
    now = serverNow();
    if (!timer) {
      timer = setInterval(() => {
        now = serverNow();
        for (const notify of listeners) notify();
      }, everyMs);
    }
    return () => {
      listeners.delete(listener);
      if (!listeners.size && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  };
  const read = () => now;
  return { subscribe, read };
}

const seconds = clock(1000);
const minutes = clock(60_000);
const still = () => () => {};

/** Perry's time now, a second at a time while `active`. */
export function useSecond(active: boolean): number {
  return useSyncExternalStore(active ? seconds.subscribe : still, seconds.read, seconds.read);
}

/** Perry's time now, a minute at a time while `active`: for "Waiting 4 days" and the like on a Board left open. */
export function useMinute(active: boolean): number {
  return useSyncExternalStore(active ? minutes.subscribe : still, minutes.read, minutes.read);
}

/** "24 s", "1 min 24 s", "2 h 5 min". */
export function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total} s`;
  const mins = Math.floor(total / 60);
  if (mins < 60) return `${mins} min ${total % 60} s`;
  const hours = Math.floor(mins / 60);
  return hours < 24 ? `${hours} h ${mins % 60} min` : `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/** " · took 1 min 5 s" for a finished piece of work; nothing under a second, which says nothing. */
export function took(startedAt: number, finishedAt: number | undefined): string {
  return finishedAt !== undefined && finishedAt - startedAt >= 1000 ? ` · took ${duration(finishedAt - startedAt)}` : "";
}

/**
 * A time as it reads inside a sentence, on Perry's clock: "at 2:30 AM", "tomorrow at 2:30 AM", "on Mon at 2:30 AM",
 * "on Dec 9" (lib/when.ts's dueLabel, which starts a line with a capital).
 */
export function atWords(at: number): string {
  const label = dueLabel(at, serverNow());
  if (/^\d/.test(label)) return `at ${label}`;
  const day = /^(Tomorrow|Yesterday) (.+)$/.exec(label);
  if (day) return `${day[1]!.toLowerCase()} at ${day[2]}`;
  const weekday = /^(\S+) (\d{1,2}:\d{2}.*)$/.exec(label);
  return weekday ? `on ${weekday[1]} at ${weekday[2]}` : `on ${label}`;
}

/** "Working for 1 min 24 s", live while its screen is in focus. */
export function Elapsed({ since, prefix, ...props }: { since: number; prefix: string } & AppTextProps) {
  const focused = useIsFocused();
  const time = useSecond(focused);
  return <AppText {...props}>{prefix} {duration(Math.max(0, time - since))}</AppText>;
}
