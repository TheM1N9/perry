/**
 * Whether the app has just restarted itself into an update (app-update.ts). iOS still names the link it was first opened
 * with then, which was followed long ago: it opens where it was instead. Read once, as the app starts.
 */
import { clearKept, readKeptNow, writeKept } from "~/chats/kept";

const KEPT = "restarting";
/** A restart takes a moment: what is older was left by one that never came. */
const SOON_MS = 60_000;
const at = readKeptNow<{ at: number }>(KEPT)?.at;
if (at !== undefined) clearKept(KEPT);

export const restarted = at !== undefined && Math.abs(Date.now() - at) < SOON_MS;
export const restarting = () => writeKept(KEPT, { at: Date.now() });
export const notRestarting = () => clearKept(KEPT);
