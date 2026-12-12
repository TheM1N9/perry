"use client";

import { useSyncExternalStore } from "react";

/**
 * What the computer is doing as it bears on how hard the pet works (pet/power.js): the screen locked, asleep, on battery,
 * hot, and the owner's power profile. The window's shell works the two numbers out and pushes them here each time anything
 * changes; this page reads them, and never asks again.
 *
 *   restMs       how long nothing may happen before he stands still (0: now, and stay so).
 *   heartbeatMs  how often he must say he is still there (0: not at all).
 */
export type PetPowerState = {
  profile: "performance" | "balanced" | "battery-saver";
  locked: boolean;
  suspended: boolean;
  battery: boolean;
  thermal: string;
  restMs: number;
  heartbeatMs: number;
};

/** In a plain browser, or before the shell has answered: as the default profile on power. */
const PLAIN: PetPowerState = { profile: "balanced", locked: false, suspended: false, battery: false, thermal: "unknown", restMs: 30_000, heartbeatMs: 60_000 };

let state = PLAIN;
const listeners = new Set<() => void>();
let off: (() => void) | undefined;
let live = 0;

const set = (next: PetPowerState | null) => {
  if (!next || JSON.stringify(next) === JSON.stringify(state)) return;
  state = next;
  for (const listener of [...listeners]) listener();
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  // One subscription to the shell for however many readers there are, taken up with the first and let go with the last.
  if (listeners.size === 1) {
    const bridge = window.perryPet;
    const token = ++live;
    off = bridge?.onPower?.(set);
    void bridge?.power?.().then((now) => { if (token === live) set(now); }, () => {});
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      live++;
      off?.();
      off = undefined;
      state = PLAIN;
    }
  };
}

export function usePower(): PetPowerState {
  return useSyncExternalStore(subscribe, () => state, () => PLAIN);
}

/** Something happened that he should show: whoever stands him still (Body) lets him move again. */
const stirs = new Set<() => void>();
export const onPetStir = (listener: () => void) => { stirs.add(listener); return () => { stirs.delete(listener); }; };
export const stirPet = () => { for (const listener of stirs) listener(); };
