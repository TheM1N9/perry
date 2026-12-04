/**
 * Settled chats in words, for the dashboard and the phone alike (convex/settle.ts). Pure, with no imports, so both
 * apps share it.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** "Deletes in 12 days", "Deletes tomorrow": when Perry deletes a settled chat. */
export function deletesIn(deletesAt: number, now = Date.now()): string {
  const days = Math.ceil((deletesAt - now) / DAY_MS);
  return days <= 0 ? "Deletes within the hour" : days === 1 ? "Deletes tomorrow" : `Deletes in ${days} days`;
}

/** "12d": the same, short enough for a row in the sidebar; the row's tooltip says it in full. */
export const deletesInShort = (deletesAt: number, now = Date.now()) => `${Math.max(0, Math.ceil((deletesAt - now) / DAY_MS))}d`;

/** Why a chat can't be settled now, as far as a list knows; Perry checks the rest and says. */
export function whyNotSettle(chat: { status: string }): string | null {
  if (chat.status === "running") return "Perry is still replying here.";
  if (chat.status === "needs-approval") return "This chat is waiting for your approval.";
  return null;
}

/** convex/settle.ts: AUTO_SETTLE_DAYS (T3's 1 to 90) and DELETE_SETTLED_DAYS, and what each starts at when turned on. */
export const SETTLE_RANGE = { min: 1, max: 90, start: 7 } as const;
export const DELETE_RANGE = { min: 1, max: 365, start: 30 } as const;
