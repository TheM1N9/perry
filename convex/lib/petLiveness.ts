import type { Doc } from "../_generated/dataModel";

/**
 * Whether a pet is running. The server knows it from the pet's open change stream (`linked`, set by
 * app/api/backend/events while the stream is open), so the pet does not report that it is still there. A pet
 * with no stream open (an older one, or the server just restarted) still counts as running for this long
 * after its last report; `todos.link` notes when the last stream closes, so a pet that closed is gone at once, not 150 s on. The desktop app's own check-in (pet/duties.js) still counts it.
 */
export const PET_GONE_MS = 150_000;
/** A pet with a stream open but no report for this long is no longer taken for running. */
const LINKED_MAX_MS = 12 * 60 * 60_000;
/** Idle this long and the owner is taken to have left the computer (the pet says so when it crosses, todos.presence). */
export const PET_ACTIVE_MS = 120_000;

export const petRunning = (row: Pick<Doc<"petPresence">, "linked" | "seenAt" | "stoppedAt">, now: number): boolean => {
  // Open: running, but not past all reason: the computer of a pet whose stream never closed (it died, or its link dropped
  // silently) is let go of after this long without a word, and the pet's next report brings it back.
  if (row.linked) return now - row.seenAt < LINKED_MAX_MS;
  // Closed: a report before that is not it still running; one after (the desktop app's own check-in) is.
  if (row.stoppedAt !== undefined && row.seenAt <= row.stoppedAt) return false;
  return now - row.seenAt < PET_GONE_MS;
};

/**
 * When the owner last touched the computer. A linked pet that last said the owner was active says it only on a
 * change, so until it says otherwise they are taken to be there still.
 */
export const petActiveAt = (row: Pick<Doc<"petPresence">, "linked" | "active" | "activeAt" | "seenAt">, now: number): number => row.linked && row.active && now - row.seenAt < LINKED_MAX_MS ? now : row.activeAt;
