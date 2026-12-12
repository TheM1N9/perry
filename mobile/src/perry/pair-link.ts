/**
 * A pairing link opened while this phone is already paired. The pair screen is shut then (app/_layout.tsx), so the
 * paired app asks about it instead (pair-link-sheet.tsx), and +native-intent.tsx keeps the router from going to the
 * shut screen. A link to another Perry, once the owner says Pair, is handed to the pair screen through `handOff`.
 *
 * From Pair until the new pairing's tabs are up, the app is switching: app/_layout.tsx shows one "Pairing…" over
 * everything then, and swaps the screens under it without sliding, so neither the closing app, the pair screen nor
 * an empty frame shows.
 *
 * One value each, replaced rather than kept: whether the paired app is up, whether the link the app was opened with
 * has been seen, the link handed over, whether the app is switching (with whoever shows it, until they go), whether
 * the pairing screens are held up a moment longer (the Connect button's tick), and whether the notifications primer
 * is due (a pairing was just made here).
 */
import { useSyncExternalStore } from "react";
import { restarted } from "~/updates/restarted";
import { parsePairLink, type PairPayload } from "./pairing";

let pairedUp = false;
let launchSeen = restarted;
let handed: PairPayload | null = null;
let switching = false;
let holding = false;
let primerDue = false;
const watching = new Set<() => void>();

/** Starts or ends the switch to another Perry. */
export function setSwitching(on: boolean) {
  if (switching === on) return;
  switching = on;
  for (const changed of [...watching]) changed();
}

/** Whether the app is switching to another Perry, re-rendering when that changes. */
export function useSwitching(): boolean {
  return useSyncExternalStore(watch, () => switching);
}

/** Keeps the pairing screens up after the pairing worked, so the Connect button's tick is seen (app/_layout.tsx). */
export function setHolding(on: boolean) {
  if (holding === on) return;
  holding = on;
  for (const changed of [...watching]) changed();
}

export function useHolding(): boolean {
  return useSyncExternalStore(watch, () => holding);
}

/** A pairing was just made on this screen: the notifications primer is offered once (push/primer.tsx). */
export function dueForPrimer(due: boolean) {
  primerDue = due;
}

/** True the first time only after a pairing was made. */
export function takePrimer(): boolean {
  const due = primerDue;
  primerDue = false;
  return due;
}

function watch(changed: () => void) {
  watching.add(changed);
  return () => { watching.delete(changed); };
}

/** How long "Paired with …" shows before the app's first screen. */
export const PAIRED_MOMENT_MS = 1000;
let pairedWith: string | null = null;

/** Pairing worked: the computer's name is shown over the app (app/_layout.tsx) as its first screen comes up; gone after PAIRED_MOMENT_MS, or when `showPaired(null)` says so. */
export function showPaired(name: string | null) {
  if (pairedWith === name) return;
  pairedWith = name;
  for (const changed of [...watching]) changed();
}

/** The computer just paired with, while the success moment shows; else null. */
export function usePairedMoment(): string | null {
  return useSyncExternalStore(watch, () => pairedWith);
}

/** perry://pair?…, or the same at /pair in a browser; null for any other address. */
export function pairLinkOf(url: string): PairPayload | Error | null {
  const own = parsePairLink(url);
  if (own !== null) return own;
  const web = /^https?:\/\/[^/?#]+\/pair\/?\?([^#]*)/i.exec(url.trim());
  return web ? parsePairLink(`perry://pair?${web[1]}`) : null;
}

/** The paired app is up (true) or gone (false); +native-intent.tsx reads it. */
export function setPairedUp(up: boolean) {
  pairedUp = up;
}

export function isPairedUp(): boolean {
  return pairedUp;
}

/** True the first time only: the link the app was opened with is taken by whichever screen shows first. Not after a restart into an update: it was taken before. */
export function takeLaunchLink(): boolean {
  if (launchSeen) return false;
  launchSeen = true;
  return true;
}

export function handOff(payload: PairPayload) {
  handed = payload;
  setSwitching(true);
}

/** Whether a link is waiting for the pair screen, which starts on "Pairing…" then rather than on its form. */
export function handingOff(): boolean {
  return handed !== null;
}

/** The link handed over, once. */
export function takeHandedOff(): PairPayload | null {
  const payload = handed;
  handed = null;
  return payload;
}
