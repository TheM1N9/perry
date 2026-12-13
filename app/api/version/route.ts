import { hostname } from "node:os";
import packageJson from "@/package.json";
import { runningCommit } from "@/convex/lib/checkout";
import { serverId } from "@/convex/lib/devices";
import { backend } from "@/server/live";

/**
 * Which Perry this is, without a key (C5): what an app checks before it talks to a server at an address it was
 * given or remembers. `apiVersion` goes up when what the apps rely on changes, and an app refuses a server below
 * the one it needs (E54, E76). `serverId` tells this Perry from another one answering at the same address, so an
 * app never sends its key to the wrong one (E10). `now` is this computer's clock, so an app shows times and
 * countdowns by Perry's clock rather than a phone's that is off (E22). Nothing here is private: no key, no data,
 * no addresses.
 */
const API_VERSION = 1;
/**
 * The dashboard makes room for the desktop app's window buttons and marks where it is dragged from, once the app
 * marks it (`html[data-desktop]` in app/globals.css): the app then draws no title bar (pet/desktop/window.js). An
 * older Perry says nothing, and keeps the app's title bar.
 */
const DESKTOP_FRAME = 1;
/**
 * This Perry has the functions the phone app records a meeting with (convex/meetings.ts startPhone and the rest). A
 * Perry older than the app says nothing, and the app then offers no recording instead of failing on its first call.
 */
const PHONE_RECORDING = 1;
/**
 * What this Perry can do for the phone app, by name. The app knows the names it relies on (mobile/src/perry/skew.ts):
 * one this list lacks is a Perry older than the app (offered an update of Perry), one it adds is a Perry newer than the
 * app (offered an update of the app). Add a name here with the server side of each new phone feature.
 */
const FEATURES = ["phoneRecording", "knowledge", "phoneUse"];

export async function GET() {
  backend(); // Opens the database, whose computer id the server id comes from.
  return Response.json(
    { apiVersion: API_VERSION, desktopFrame: DESKTOP_FRAME, phoneRecording: PHONE_RECORDING, features: FEATURES, perryVersion: packageJson.version, commit: await runningCommit(), serverId: serverId(), name: hostname(), now: Date.now() },
    { headers: { "cache-control": "no-store" } },
  );
}
