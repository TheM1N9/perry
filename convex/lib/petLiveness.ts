import type { Doc } from "../_generated/dataModel";

/**
 * Whether a pet is running. The server knows it from the pet's open change stream (`linked`, set by
 * app/api/backend/events while the stream is open), so the pet does not report that it is still there. A pet
 * with no stream open (an older one, or the server just restarted) still counts as running for this long
 * after its last report; `todos.link` forgets the last report when the last stream closes, so a pet that closed is gone at once, not 150 s on. The desktop app's own check-in (pet/duties.js) still counts it.
 */
export const PET_GONE_MS = 150_000;
/** Idle this long and the owner is taken to have left the computer (the pet says so when it crosses, todos.presence). */
export const PET_ACTIVE_MS = 120_000;

export const petRunning = (row: Pick<Doc<"petPresence">, "linked" | "seenAt">, now: number): boolean => Boolean(row.linked) || now - row.seenAt < PET_GONE_MS;

/**
 * When the owner last touched the computer. A linked pet that last said the owner was active says it only on a
 * change, so until it says otherwise they are taken to be there still.
 */
export const petActiveAt = (row: Pick<Doc<"petPresence">, "linked" | "active" | "activeAt">, now: number): number => row.linked && row.active ? now : row.activeAt;
