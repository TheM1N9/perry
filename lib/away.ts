/** A gap shorter than this is not being away: "While you were away" (convex/away.ts) is shown after one at least this long. */
export const AWAY_MS = 4 * 60 * 60_000;
/** How often a screen in front says it is still being looked at. A gap is measured from the last of these. */
export const LOOK_MS = 5 * 60_000;

/** Whether a screen last looked at at `lastLook` was away: nothing before it was ever kept is not. */
export const wasAway = (lastLook: number | null, now = Date.now()): boolean => lastLook !== null && now - lastLook >= AWAY_MS;
