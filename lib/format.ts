"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { visibleInterval } from "./visible-interval";

/** A server error without the transport's prefixes and stack. */
export function errorText(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  return text
    .replace(/^\[CONVEX [^\]]*\]\s*/, "")
    .replace(/^\[Request ID: [^\]]*\]\s*/, "")
    .replace(/^Server Error\s*/, "")
    .replace(/^Uncaught Error:\s*/, "")
    .split("\n    at ")[0]
    .trim();
}

/**
 * One clock for each rate the time is shown at, shared by everything showing it, so a page of "5 min. ago" rows ticks
 * once and together rather than once per row (pingdotgg/t3code#21195). A clock runs only while something shows it, and
 * leaves this map with its last listener.
 */
type Clock = { now: number; listeners: Set<() => void>; stop: () => void };
const clocks = new Map<number, Clock>();

/** The current time, refreshed on an interval so relative times stay true. */
export function useNow(intervalMs = 30_000) {
  // Until a clock runs for this rate (and on the server, where none does), the time this component first rendered.
  const [first] = useState(() => Date.now());
  const subscribe = useCallback((notify: () => void) => {
    let clock = clocks.get(intervalMs);
    if (!clock) {
      // Not while the page is hidden; shown again, it ticks once at once.
      const made: Clock = { now: Date.now(), listeners: new Set(), stop: visibleInterval(() => {
        made.now = Date.now();
        for (const listener of [...made.listeners]) listener();
      }, intervalMs) };
      clocks.set(intervalMs, made);
      clock = made;
    }
    const running = clock;
    running.listeners.add(notify);
    return () => {
      running.listeners.delete(notify);
      if (running.listeners.size || clocks.get(intervalMs) !== running) return;
      running.stop();
      clocks.delete(intervalMs);
    };
  }, [intervalMs]);
  const read = () => clocks.get(intervalMs)?.now ?? first;
  return useSyncExternalStore(subscribe, read, () => first);
}

/** What the shared second writes, and the one interval that writes it, running only while something listens. */
const ticking = new Set<() => void>();
let stopClock: (() => void) | undefined;

function onSecond(write: () => void): () => void {
  ticking.add(write);
  stopClock ??= visibleInterval(() => { for (const each of ticking) each(); }, 1000);
  return () => {
    ticking.delete(write);
    if (ticking.size === 0 && stopClock) { stopClock(); stopClock = undefined; }
  };
}

/**
 * A ref for an element whose text is a time that runs ("12s"): it writes
 * `format(now)` into the element, and while `live`, again each second from
 * one shared clock, so nothing around it renders again as the time goes.
 * The element must have no children of its own. Unmounting it (React 19
 * calls the cleanup a ref returns) stops its writes, and the clock with the
 * last of them.
 */
export function tickText(format: (now: number) => string, live = true) {
  return tick((node, now) => {
    const text = format(now);
    if (node.textContent !== text) node.textContent = text;
  }, live);
}

/** tickText for any write: `write(node, now)` now, and while `live`, each second from the same shared clock. */
export function tick<T extends HTMLElement>(write: (node: T, now: number) => void, live = true) {
  return (node: T | null) => {
    if (!node) return;
    const each = () => write(node, Date.now());
    each();
    return live ? onSecond(each) : undefined;
  };
}

// Hermes, the phone app's engine, has no Intl.RelativeTimeFormat: building one at import crashed the app on launch.
const SHORT: Partial<Record<Intl.RelativeTimeFormatUnit, string>> = { year: "yr.", month: "mo.", week: "wk.", day: "day", hour: "hr.", minute: "min." };
let relative: Pick<Intl.RelativeTimeFormat, "format"> | undefined;
const relativeFormat = () => relative ??= typeof Intl.RelativeTimeFormat === "function"
  ? new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" })
  : {
      format: (value: number, unit: Intl.RelativeTimeFormatUnit) => {
        if (unit === "day" && Math.abs(value) === 1) return value < 0 ? "yesterday" : "tomorrow";
        const label = unit === "day" && Math.abs(value) !== 1 ? "days" : SHORT[unit] ?? unit;
        return value < 0 ? `${-value} ${label} ago` : `in ${value} ${label}`;
      },
    };
const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 31_536_000_000], ["month", 2_592_000_000], ["week", 604_800_000],
  ["day", 86_400_000], ["hour", 3_600_000], ["minute", 60_000],
];

/** "5 min. ago", "in 2 hr.", "now". */
export function ago(timestamp: number, now = Date.now()): string {
  const diff = timestamp - now;
  if (Math.abs(diff) < 45_000) return "now";
  for (const [unit, ms] of UNITS) {
    if (Math.abs(diff) >= ms || unit === "minute") return relativeFormat().format(Math.round(diff / ms), unit);
  }
  return "now";
}

export const fullDate = (timestamp: number, timeZone?: string) =>
  new Date(timestamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone });

export const timeOf = (timestamp: number) =>
  new Date(timestamp).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export const bytes = (size: number) =>
  size < 1024 * 1024 ? `${Math.max(1, Math.round(size / 1024))} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * Copy text. The async clipboard needs a secure context, and the dashboard is
 * also opened over plain http from other devices, so there is a fallback.
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) return await navigator.clipboard.writeText(text);
  const focused = document.activeElement as HTMLElement | null;
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  // An open modal makes the rest of the page inert, so the textarea goes inside it.
  (focused?.closest("[role=dialog]") ?? document.body).append(area);
  area.select();
  try {
    if (!document.execCommand("copy")) throw new Error("The browser did not allow copying.");
  } finally {
    area.remove();
    focused?.focus();
  }
}
