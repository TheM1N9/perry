/**
 * Links from outside the app, before the router takes them. While paired, a pairing link stays where the app is and
 * is asked about there (src/perry/pair-link-sheet.tsx): the pair screen is shut while a pairing lasts.
 */
import { isPairedUp, pairLinkOf } from "~/perry/pair-link";

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  if (!initial && isPairedUp() && pairLinkOf(path) !== null) return null;
  return path;
}
