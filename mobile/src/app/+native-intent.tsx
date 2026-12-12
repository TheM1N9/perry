/**
 * Links from outside the app, before the router takes them. While paired, a pairing link stays where the app is and
 * is asked about there (src/perry/pair-link-sheet.tsx): the pair screen is shut while a pairing lasts.
 */
import { routeNotesLink } from "~/intents/notes";
import { routeQuickLink } from "~/intents/shortcuts";
import { isPairedUp, pairLinkOf } from "~/perry/pair-link";
import { sentSomewhere } from "~/perry/sent";
import { restarted } from "~/updates/restarted";

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  // Restarted into an update, the app is named the link it was first opened with: it goes back to where it was instead.
  if (initial && restarted) return "/";
  // Siri's Start and Stop taking notes (src/intents/notes.ts); unpaired, the screen is shut and the pairing shows.
  // Android's Add a to-do and Today's list, answered by a dialog (src/intents/shortcuts.ts).
  const quick = routeQuickLink(path, initial);
  if (quick !== undefined) return quick;
  const notes = routeNotesLink(path, initial);
  // A warm link is somewhere sent too: Place then keeps the record screen instead of resetting to New chat (src/perry/place.tsx).
  if (notes !== undefined) { if (!initial) sentSomewhere(); return notes; }
  // Back after a while the app opens on New chat, unless a link says where to go.
  if (!initial) sentSomewhere();
  if (!initial && isPairedUp() && pairLinkOf(path) !== null) return null;
  return path;
}
