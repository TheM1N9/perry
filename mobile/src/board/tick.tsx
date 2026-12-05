/**
 * One second tick for every live timer on screen, on Perry's clock (E22): it runs while a focused screen shows a
 * timer and stops when the last one goes or its screen loses focus, so a Board left open for days ticks only while
 * it is seen. Each timer re-renders its own text, not the row around it.
 */
import { useIsFocused } from "expo-router";
import { useSyncExternalStore } from "react";
import { serverNow } from "~/perry/clock";
import { AppText, type AppTextProps } from "~/t3/components/ui/AppText";

let now = serverNow();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    now = serverNow();
    timer = setInterval(() => {
      now = serverNow();
      for (const notify of listeners) notify();
    }, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}
const still = () => () => {};
const read = () => now;

/** Perry's time now, a second at a time while `active`. */
export function useSecond(active: boolean): number {
  return useSyncExternalStore(active ? subscribe : still, read, read);
}

/** "24 s", "1 min 24 s", "2 h 5 min". */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/** "Working for 1 min 24 s", live while its screen is in focus. */
export function Elapsed({ since, prefix, ...props }: { since: number; prefix: string } & AppTextProps) {
  const focused = useIsFocused();
  const time = useSecond(focused);
  return <AppText {...props}>{prefix} {duration(Math.max(0, time - since))}</AppText>;
}
