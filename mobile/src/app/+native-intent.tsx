/**
 * Links from outside the app, before the router takes them. While paired, a pairing link stays where the app is and
 * is asked about there (src/perry/pair-link-sheet.tsx): the pair screen is shut while a pairing lasts.
 */
import { isPairedUp, pairLinkOf } from "~/perry/pair-link";
import { sentSomewhere } from "~/perry/sent";

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  // Back after a while the app opens on New chat, unless a link says where to go.
  if (!initial) sentSomewhere();
  if (!initial && isPairedUp() && pairLinkOf(path) !== null) return null;
  return path;
}
