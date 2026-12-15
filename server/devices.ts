import { createHash, timingSafeEqual } from "node:crypto";
import { resolve, sep } from "node:path";
import type { Doc } from "../convex/_generated/dataModel";
import { AuthenticationError } from "../convex/lib/auth";
import { DEVICE_KEY_PREFIX, PET_KEY_PREFIX } from "../convex/lib/devices";
import { DEVICE_REFUSAL, DEVICE_REMOVED } from "../lib/session-key";
import { PATHS } from "../runner/home";
import { anywhereMark, backend } from "./live";
import type { Runtime } from "./runtime";
import { ANYWHERE_HEADER, DEVICE_SESSION_PREFIX, deviceOfSession, sameSecret } from "./session";

/**
 * A desktop pet on another of the owner's computers calls Perry with a key of
 * its own, made as it paired (convex/pet.ts), never the dashboard key. That key
 * opens what the pet's page (components/pet) does and nothing more: the chats,
 * to-dos and approvals it shows, noting things down, its check-ins and the looks at the screen asked
 * of it. Not the keys, settings, memory, connectors or other computers, and not
 * pairing another.
 *
 * Every function checks the dashboard key itself (convex/lib/auth.ts), so this
 * is where a pet's key is let in, before any function runs: the key is looked
 * up, the function must be one of these, and the call goes on as the owner's,
 * told which pet it is where that matters. A function left off this list is
 * refused to a pet, never opened by mistake.
 */
const PET_CALLS: Record<string, "which pet" | true> = {
  "todos:board": true, "todos:add": true, "todos:restore": true, "todos:setDone": true, "todos:pushBack": true, "todos:remove": true, "todos:setRepeat": true, "todos:endDay": true,
  "todos:presence": "which pet", "todos:calling": "which pet", "pet:permissions": "which pet",
  "approvals:pending": true, "approvals:pendingCount": true, "approvals:decide": true,
  "questions:pendingCount": true, "questions:pendingForOwner": true,
  "dashboard:getInbox": true, "dashboard:dismissInbox": true, "dashboard:getShortcuts": true, "dashboard:getActivity": true,
  "dashboard:listChats": true, "dashboard:listChatsPage": true, "dashboard:chatSummary": true, "dashboard:getChat": true, "dashboard:getChatMessages": true, "dashboard:markChatSeen": true,
  "dashboard:createChat": true, "dashboard:sendChat": true, "dashboard:stopChat": true, "dashboard:registerAttachment": true,
  "screen:controllingTurn": "which pet", "screen:takeover": "which pet",
  "screen:getSetting": true, "screen:asked": "which pet", "screen:pending": "which pet", "screen:claim": "which pet",
  "screen:reservePicture": "which pet", "media:keepScreenshot": true, "screen:countdown": "which pet", "screen:fulfil": "which pet",
  // Listening to a call on that computer: sending what it hears, its own heads-ups. Nothing here reads a transcript or a page back.
  "writing:speech": true,
  "meetings:pet": "which pet", "meetings:start": "which pet", "meetings:heard": "which pet", "meetings:alive": "which pet", "meetings:appendSegments": "which pet", "meetings:finish": "which pet", "meetings:abandon": "which pet", "meetings:discard": "which pet", "meetings:dismissUpcoming": true,
  "speech:transcribe": "which pet",
  "updates:status": true, "updates:update": true,
  "pause:status": true, "pause:set": true,
  // Perry's own notices on his page, with the button each carries, and putting one away.
  "notices:open": true, "notices:dismiss": true, "notices:respond": true,
  // That the owner has talked to him, for the welcome page. It says nothing of what was said.
  "pet:heardVoice": true, "pet:character": true,
  // Noting something down from him: "/note <words>" to the Inbox note, and a reply kept as a note. Nothing reads notes back.
  "notes:jot": true, "notes:fromChat": true,
  // How much of each engine's plan is used, so he warns before a reply fails for it.
  "usage:limits": true,
  // His pictures of the screen, sent into a chat and shown in it (app/api/media).
  "media:canStoreLocally": true, "media:localAttachment": true,
  // A picture from the web in a reply, when the owner asks to see it.
  "web:picture": true,
  // What his page also asks, and was refused on another computer: a reply as it streams, the owner's timezone,
  // and opening a dashboard page in a tab already open.
  "turnStreams:getChatStream": true, "jobs:setTimezone": true, "pet:askToOpen": true, "pet:claimOpen": true,
  // His own check-in, which says which device he is.
  "devices:checkIn": "which pet",
};

/**
 * A phone or desktop app (convex/devices.ts) may call every public function
 * but these (C3): what would let a lost phone take the rest of Perry with it.
 * Each takes the dashboard key, so the owner keeps them; a device is refused
 * with "Not available on this device" (E12). Rotating the dashboard key is a
 * route of its own (app/api/session/rotate) that only the owner's own key or
 * session opens, as does /api/backend/admin (E70).
 */
const DEVICE_DENIED: ReadonlySet<string> = new Set([
  // Pairing and removing devices: desktop pets, phones and desktop apps.
  "pet:pair", "pet:cancelPairing", "pet:redeem", "pet:removeDevice",
  "devices:pairStart", "devices:cancelPairing", "devices:redeem", "devices:rename", "devices:remove",
  // Computers: cutting a runner loose, or letting it act without asking. Runner tokens themselves are made only
  // by `perry connect`, with the dashboard key on Perry's computer.
  "dashboard:revokeRunner", "dashboard:setRunnerPolicy",
  // Sync pairing: joining, leaving and changing the group of computers.
  "sync:pair", "sync:cancelPairing", "sync:join", "sync:remove", "sync:leave", "sync:setAddress", "sync:setPrimary", "sync:setTakeover",
  // Connector credentials and secrets: setting or clearing service keys and saved logins, connecting and
  // disconnecting connector accounts, engine sign-in, WhatsApp linking. Lists that never hold a value
  // (dashboard:getKeys, dashboard:getVault) stay open, so the pages that show them still load.
  "dashboard:setKey", "dashboard:clearKey", "dashboard:saveToVault", "dashboard:removeFromVault",
  "dashboard:connectToolkit", "dashboard:connectToolkitWithToken", "dashboard:disconnectAccount",
  "engines:requestAuth",
  "whatsapp:startLinking", "whatsapp:unlink", "whatsapp:newPairingCode",
  // Updates: Perry's own and the engines'. A phone may look for Perry's and ask for it (PHONE_MAY). It may not turn the
  // night's update off: a lost phone would leave Perry without fixes, and nothing would show it.
  "updates:update", "updates:start", "updates:download", "updates:check", "updates:setAuto", "engineUpdates:request", "engineUpdates:install",
  // Who can reach Perry: opening it to the network, or to the tailnet over Tailscale (convex/network.ts).
  "network:setAccess", "network:setRemote",
  // The same from anywhere: turning it on, whose relays it uses, and the key phones know this computer by (convex/anywhere.ts).
  "anywhere:set", "anywhere:setRelays", "anywhere:replaceKey",
  // Admin: who owns Perry on Telegram, and handing it to another chat.
  "dashboard:startPairing", "dashboard:unclaim",
]);

/**
 * Of those, what a phone may still call: updating Perry, for an owner away from the computer. It chooses nothing:
 * Perry moves only forward, to the newest version of the channel he already follows (convex/lib/checkout.ts), once his
 * work is done. `expectedSha` can only refuse, when that is no longer the version it names.
 */
const PHONE_MAY: ReadonlySet<string> = new Set(["updates:check", "updates:update"]);

/** Functions that ask which device is calling: a device's calls name it, and no other. */
const WHICH_DEVICE = (path: string) => PET_CALLS[path] === "which pet" || path === "devices:list" || path === "pet:openRequest" || path === "approvals:decide" || path === "contacts:answerForDashboard" || path === "questions:answer" || path.startsWith("push:") || path.startsWith("phoneUse:")
  // Settled by the owner on which app (settle.ts, settledBy).
  || path === "settle:settleChat" || path === "settle:unsettleChat";

/** Refused: the server answers 403 with this as the reason. */
export class Refused extends Error { override name = "Refused"; }

function isDashboardKey(key: string): boolean {
  const expected = process.env.DASHBOARD_KEY;
  if (!expected) return false;
  const a = Buffer.from(key);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The devices keys were last found to name, so a burst of calls from one phone looks its key up once rather than
 * queueing a database turn per call behind every query. Any write to petDevices (pairing, removing, a check-in)
 * empties it in the same turn as the commit, so a removed device is refused from its very next call. Kept on the
 * runtime (one per backend, whichever bundled copy of this file asks) and capped.
 */
const KEYS = Symbol.for("perry.deviceKeys");
const KEY_CACHE = 256;
type Found = Doc<"petDevices"> | null;

function keyCache(runtime: Runtime): Map<string, Found> {
  const holder = runtime as unknown as { [KEYS]?: Map<string, Found> };
  if (holder[KEYS]) return holder[KEYS];
  const cache = new Map<string, Found>();
  runtime.events.on("change", (tables: string[]) => { if (tables.includes("petDevices")) cache.clear(); });
  return holder[KEYS] = cache;
}

async function lookUp(runtime: Runtime, cacheKey: string, find: () => Found | Promise<Found>): Promise<Found> {
  const cache = keyCache(runtime);
  if (cache.has(cacheKey)) return cache.get(cacheKey)!;
  // Read and kept in the database's own turn, so no write to petDevices can fall between the two.
  const found = await runtime.exclusive(async () => {
    // A burst that missed together shares the first lookup.
    if (cache.has(cacheKey)) return cache.get(cacheKey)!;
    const device = await find();
    if (cache.size >= KEY_CACHE) cache.delete(cache.keys().next().value!);
    cache.set(cacheKey, device);
    return device;
  });
  return found;
}

/** The SHA-256 a device key is stored by (convex/lib/devices.ts hashOf, the same hex), without an async crypto.subtle call. */
const keyHashOf = (key: string) => createHash("sha256").update(key).digest("hex");

/**
 * The paired device a key belongs to: a pet's or an app's own key, or a device
 * session's token (server/session.ts). Undefined for a key that is neither
 * (the dashboard key, a runner's token, nonsense), null for one whose device
 * was removed. For whatever else needs to let a device in, such as
 * `Authorization: Bearer` on the event stream (C6).
 */
export async function authorizeDeviceKey(key: string): Promise<Doc<"petDevices"> | null | undefined> {
  if (isDashboardKey(key)) return undefined;
  const runtime = backend();
  if (key.startsWith(DEVICE_SESSION_PREFIX)) {
    const id = deviceOfSession(key);
    if (!id) return undefined;
    return await lookUp(runtime, `id:${id}`, () => {
      const device = runtime.store.get(id);
      return device && runtime.store.tableOf(id) === "petDevices" ? device as Doc<"petDevices"> : null;
    });
  }
  if (!key.startsWith(PET_KEY_PREFIX) && !key.startsWith(DEVICE_KEY_PREFIX)) return undefined;
  const keyHash = keyHashOf(key);
  return await lookUp(runtime, `key:${keyHash}`, () => runtime.store.query("petDevices").withIndex("by_key_hash", (q) => q.eq("keyHash", keyHash)).first() as Promise<Found>);
}

/**
 * Whether a request may use `key`. Always, but for one a phone made from anywhere (server/anywhere-worker.mjs): that
 * one only its own device's key, which the worker names by the key the phone's connection proved. So a key copied
 * from another phone opens nothing there, nor does the dashboard key, a session or a runner's token.
 */
export async function keyIsTheirs(request: Request, key: unknown): Promise<boolean> {
  const marked = request.headers.get(ANYWHERE_HEADER);
  if (marked === null) return true;
  const [mark, phone] = marked.split(".", 2);
  const expected = anywhereMark();
  // A mark that isn't the running worker's: someone posing as it, or one that has just been replaced.
  if (!expected || !phone || !sameSecret(mark, expected)) return false;
  return typeof key === "string" && key.startsWith(DEVICE_KEY_PREFIX) && (await authorizeDeviceKey(key))?._id === phone;
}

/** A request's `Authorization: Bearer`. */
export const bearerOf = (request: Request): string | undefined => request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];

/**
 * A call's arguments as the function is to get them. Calls with the dashboard
 * key, or with no device's key, are left as they are, for the function to
 * check. A device's key (or its dashboard session) becomes the owner's for
 * what its kind may call, with `device` set to it where the function asks
 * which; anything else is refused.
 */
export async function asDevice(path: string, args: unknown): Promise<unknown> {
  const key = (args as { key?: unknown } | null)?.key;
  // Synced, the pet on this computer itself is a pet device of its own, so a look or a meeting asked of one
  // computer's pet is never taken by another's (failure-cases.md, 34). Only pets call these.
  if (typeof key === "string" && isDashboardKey(key) && PET_CALLS[path] === "which pet") {
    const pet = (globalThis as { __perrySync?: { enabled(): boolean; localPet(): string | null } }).__perrySync;
    const local = pet?.enabled() ? pet.localPet() : null;
    const passed = args as Record<string, unknown>;
    if (local && passed.device === undefined) return { ...passed, device: local };
    return args;
  }
  if (typeof key !== "string") return args;
  const device = await authorizeDeviceKey(key);
  if (device === undefined) return args;
  if (!device) {
    if (key.startsWith(PET_KEY_PREFIX)) throw new Refused("This computer's desktop pet was removed from Perry. Pair it again from Settings → Perry on Perry's computer.");
    // A 401, which the apps take as being unpaired (E6).
    throw new AuthenticationError(DEVICE_REMOVED);
  }
  const passed = args as Record<string, unknown>;
  const kind = device.kind ?? "pet";
  if (kind === "pet") {
    if (!PET_CALLS[path]) {
      // His page calling something off the list is a gap here, or someone trying the key: either way, worth a line in the log.
      console.warn(`[perry] refused the desktop pet on ${device.name}: it cannot call ${path}`);
      throw new Refused(`A desktop pet on another computer cannot call ${path}.`);
    }
    if (path === "dashboard:sendChat" && passed.runnerId !== undefined) {
      throw new Refused("Choose the chat's computer from the dashboard.");
    }
  } else if (DEVICE_DENIED.has(path) && !(kind === "phone" && PHONE_MAY.has(path))) {
    console.warn(`[perry] refused the ${kind} ${device.name}: it cannot call ${path}`);
    throw new Refused(DEVICE_REFUSAL);
  }
  // A file is attached from where the device's upload was saved, in Perry's uploads folder, never from elsewhere on
  // this computer: a device's key never reads Perry's own files (its keys among them).
  if (path === "dashboard:registerAttachment" && (typeof passed.localPath !== "string" || !resolve(passed.localPath).startsWith(resolve(PATHS.uploads) + sep))) {
    throw new Refused(kind === "pet" ? "A desktop pet on another computer attaches only the pictures it sent." : "Not available on this device: attach a file by uploading it.");
  }
  const owner: Record<string, unknown> = { ...passed, key: process.env.DASHBOARD_KEY };
  if (WHICH_DEVICE(path)) return { ...owner, device: device._id };
  if (kind === "pet") delete owner.device;
  return owner;
}
