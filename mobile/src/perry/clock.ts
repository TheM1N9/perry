/**
 * Perry's clock, not this phone's (E22). Every time /api/version answers it
 * says what time it is on Perry's computer; how far this phone's clock is off
 * is kept, so countdowns and "today" read the same as on the computer even on
 * a phone whose clock is wrong. Expiry itself is always decided by the server.
 */

let offsetMs = 0;

/** From one /api/version answer: `now` is the server's, `sentAt`/`receivedAt` this phone's either side of it. */
export function noteServerTime(now: unknown, sentAt: number, receivedAt: number): void {
  if (typeof now !== "number" || !Number.isFinite(now)) return;
  // Halfway through the round trip is the best guess at when the server read its clock.
  offsetMs = now - (sentAt + receivedAt) / 2;
}

/** The time now, by Perry's clock (this phone's until the server has said). */
export const serverNow = () => Date.now() + offsetMs;
