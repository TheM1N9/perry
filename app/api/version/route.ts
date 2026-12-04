import { hostname } from "node:os";
import packageJson from "@/package.json";
import { git } from "@/convex/lib/checkout";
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

/** The commit this server started on, read once: an update restarts it. */
let commit: Promise<string | null> | null = null;
const commitOf = () => commit ??= git(process.cwd(), ["rev-parse", "HEAD"], 5_000).then((result) => (result.ok && /^[0-9a-f]{40}$/.test(result.output) ? result.output : null));

export async function GET() {
  backend(); // Opens the database, whose computer id the server id comes from.
  return Response.json(
    { apiVersion: API_VERSION, desktopFrame: DESKTOP_FRAME, perryVersion: packageJson.version, commit: await commitOf(), serverId: serverId(), name: hostname(), now: Date.now() },
    { headers: { "cache-control": "no-store" } },
  );
}
