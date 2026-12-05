/**
 * A pairing link opened while this phone is already paired. The pair screen is shut then (app/_layout.tsx), so the
 * paired app asks about it instead (pair-link-sheet.tsx), and +native-intent.tsx keeps the router from going to the
 * shut screen. A link to another Perry, once the owner says Pair, is handed to the pair screen through `handOff`.
 *
 * One value each, replaced rather than kept: whether the paired app is up, whether the link the app was opened with
 * has been seen, and the link handed over.
 */
import { parsePairLink, type PairPayload } from "./pairing";

let pairedUp = false;
let launchSeen = false;
let handed: PairPayload | null = null;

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

/** True the first time only: the link the app was opened with is taken by whichever screen shows first. */
export function takeLaunchLink(): boolean {
  if (launchSeen) return false;
  launchSeen = true;
  return true;
}

export function handOff(payload: PairPayload) {
  handed = payload;
}

/** Whether a link is waiting for the pair screen: the paired app shows "Pairing…" while it goes. */
export function handingOff(): boolean {
  return handed !== null;
}

/** The link handed over, once. */
export function takeHandedOff(): PairPayload | null {
  const payload = handed;
  handed = null;
  return payload;
}
