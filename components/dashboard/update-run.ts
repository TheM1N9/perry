"use client";

import { useSyncExternalStore } from "react";

/**
 * The update this tab started, kept in one place so that the sidebar's button, Settings, the pet and the offline
 * banner all say the same thing about it. Installing restarts Perry, so what the tab knows is kept in sessionStorage
 * (the platform's own, per tab) as well: a page reloaded or reopened while Perry is away still knows an update is
 * why. One record, replaced each time, so nothing here grows.
 */

const RUN = "perry.update.reload";
const DONE = "perry.update.done";

export type UpdateRun = {
  /** `starting`: checking and downloading, which the server does while this tab waits. `installing`: handed over; Perry restarts and then answers as the new version. */
  step: "starting" | "installing";
  sha?: string;
  /** The last update's id when this one began: a result with another id is this one's. */
  previous?: string;
  since: number;
};
/** `sha`: the update it was about; a newer one starts afresh. */
export type UpdateFailure = { id: number; message: string; details?: string; sha?: string };

let run: UpdateRun | null | undefined;
let failure: UpdateFailure | null = null;
let failures = 0;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function store(next: UpdateRun | null) {
  run = next;
  try {
    if (next?.step === "installing") sessionStorage.setItem(RUN, JSON.stringify(next));
    else sessionStorage.removeItem(RUN);
  } catch { /* storage blocked: the update is still tracked in memory */ }
  emit();
}

function read(): UpdateRun | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(RUN) ?? "null");
    if (saved && typeof saved === "object" && typeof saved.sha === "string") return { step: "installing", sha: saved.sha, previous: typeof saved.previous === "string" ? saved.previous : undefined, since: typeof saved.since === "number" ? saved.since : Date.now() };
    if (saved) sessionStorage.removeItem(RUN);
  } catch { /* storage blocked, or not ours: nothing to resume */ }
  return null;
}

export const currentRun = (): UpdateRun | null => (run === undefined ? (run = read()) : run);
export const currentFailure = () => failure;

export const useUpdateRun = () => useSyncExternalStore(subscribe, currentRun, () => null);
export const useUpdateFailure = () => useSyncExternalStore(subscribe, currentFailure, () => null);
/** Perry is being updated and will answer again by itself: his being away is expected. */
export const useUpdateRestarting = () => useSyncExternalStore(subscribe, () => currentRun()?.step === "installing", () => false);

export function beginRun() {
  failure = null;
  store({ step: "starting", since: Date.now() });
}
export function handOver(sha: string | undefined, previous: string | undefined) {
  failure = null;
  store({ step: "installing", sha, previous, since: Date.now() });
}
export function endRun() {
  if (currentRun()) store(null);
}
export function failRun(message: string, details?: string, sha?: string) {
  failure = { id: ++failures, message, details, sha };
  store(null);
}
export function dismissFailure() {
  if (!failure) return;
  failure = null;
  emit();
}

/** The page about to reload because Perry updated: the next one says so, once. */
export function rememberUpdated() {
  try { sessionStorage.setItem(DONE, "1"); } catch { /* storage blocked: the reload just isn't announced */ }
}
export function takeUpdated(): boolean {
  try {
    const done = sessionStorage.getItem(DONE) === "1";
    if (done) sessionStorage.removeItem(DONE);
    return done;
  } catch { return false; }
}
