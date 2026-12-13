import { hostname } from "node:os";
import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { AnywhereView } from "./anywhere";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, mutation, query, type MutationCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { DEVICE_KEY_PREFIX, hashOf, newCode, newKey, PAIRING_MISSES, PAIRING_MS, pairingLink, pairingUrls, plainCode, serverId } from "./lib/devices";
import { ArgumentError } from "../server/validate";

/**
 * Phones and desktop apps paired with Perry (Settings → Devices). Pairing
 * works as the desktop pet's does (pet.ts), with the same one-time code: 8
 * letters, good for 10 minutes, closed after 10 wrong tries. The code comes
 * with a link for the app to scan (perry://pair, C2) naming where to find
 * this Perry and which Perry it is; the app trades the code for a key of its
 * own, kept here only as a hash, which opens everything but a short list
 * (server/devices.ts). Removing a device takes that key away at once, and
 * every dashboard session made with it (server/session.ts).
 *
 * A device's own calls come with `device` set to it by the server; the
 * owner's never do.
 */

const KINDS = v.union(v.literal("phone"), v.literal("desktop"));
type AppKind = "phone" | "desktop";

/** Check-ins closer together than this only touch the row when something it shows changed. */
const CHECK_IN_EVERY_MS = 60_000;

export type DeviceView = {
  id: Id<"petDevices">;
  name: string;
  kind: AppKind;
  platform?: string;
  appVersion?: string;
  pairedAt: number;
  lastSeenAt?: number;
  /** The device this page is open on, in a device's dashboard view. */
  you: boolean;
};

export type DevicesView = {
  /** Phone reachability shares the device list's live subscription in Settings and setup. */
  anywhere: Omit<AnywhereView, "relays">;
  /** Newest first. */
  devices: DeviceView[];
  /**
   * The pairing code last made and not yet used or cancelled: when it stops working, and whether 10 wrong tries
   * closed it first (E2), so Settings can say why it no longer works. The code itself is shown once, as it is made.
   */
  pairing: { expiresAt: number; closed: boolean } | null;
};

const isApp = (device: Doc<"petDevices">): device is Doc<"petDevices"> & { kind: AppKind } => device.kind === "phone" || device.kind === "desktop";

const openPairing = async (ctx: MutationCtx) => {
  const pairing = await ctx.db.query("petPairing").first();
  return pairing && pairing.expiresAt > Date.now() && pairing.misses < PAIRING_MISSES ? pairing : null;
};

/**
 * Trade a pairing code: true when it is the open one, which is used up; otherwise why not, with the wrong try
 * counted against the open code (E1, E2). Shared with the desktop pet's pairing (pet.ts). A code made for a phone
 * or a computer (C2) is kept, not used up, when another kind of app brings it.
 */
export async function takePairingCode(ctx: MutationCtx, code: string, kind?: AppKind | "pet"): Promise<true | "expired" | "wrong" | "closed" | "kind"> {
  const open = await openPairing(ctx);
  if (!open) return "expired";
  if (open.codeHash !== await hashOf(plainCode(code))) {
    await ctx.db.patch(open._id, { misses: open.misses + 1 });
    return open.misses + 1 >= PAIRING_MISSES ? "closed" : "wrong";
  }
  if (open.kind && open.kind !== kind) return "kind";
  await ctx.db.delete(open._id);
  return true;
}

/**
 * A paired device gone: its key stops working with its row (server/devices.ts), and with it its check-ins, its
 * push tokens (E72), and any look at the screen still waiting on it.
 */
export async function forgetDevice(ctx: MutationCtx, id: Id<"petDevices">, why: string): Promise<void> {
  await ctx.db.delete(id);
  for (const row of await ctx.db.query("petPresence").collect()) if (row.device === id) await ctx.db.delete(row._id);
  for (const row of await ctx.db.query("pushTokens").withIndex("by_device", (q) => q.eq("device", id)).collect()) await ctx.db.delete(row._id);
  for (const row of await ctx.db.query("liveActivities").withIndex("by_device", (q) => q.eq("device", id)).collect()) await ctx.db.delete(row._id);
  for (const row of await ctx.db.query("screenLooks").withIndex("by_status", (q) => q.eq("status", "asked")).collect()) {
    if (row.device === id) await ctx.db.patch(row._id, { status: "failed", error: why });
  }
}

/** The phones and desktop apps paired, for Settings → Devices. */
export const list = query({
  args: { key: v.string(), device: v.optional(v.id("petDevices")) },
  handler: async (ctx, args): Promise<DevicesView> => {
    assertDashboardKey(args.key);
    const pairing = await ctx.db.query("petPairing").first();
    // Both reads belong to this transaction, so a relay change also refreshes the list.
    const { available, on, state, problem } = await ctx.runQuery(api.anywhere.status, { key: args.key });
    return {
      anywhere: { available, on, state, problem },
      devices: (await ctx.db.query("petDevices").order("desc").collect()).filter(isApp).map((device) => ({
        id: device._id,
        name: device.name,
        kind: device.kind,
        platform: device.platform,
        appVersion: device.appVersion,
        pairedAt: device.pairedAt,
        lastSeenAt: device.lastSeenAt,
        you: device._id === args.device,
      })),
      pairing: pairing ? { expiresAt: pairing.expiresAt, closed: pairing.misses >= PAIRING_MISSES } : null,
    };
  },
});

/** A new pairing code, in place of any still open (the desktop pet's too). */
export const makeCode = internalMutation({
  args: { kind: v.optional(KINDS) },
  returns: v.object({ code: v.string(), expiresAt: v.number() }),
  handler: async (ctx, args) => {
    const code = newCode();
    const row = { codeHash: await hashOf(code), expiresAt: Date.now() + PAIRING_MS, misses: 0, ...(args.kind ? { kind: args.kind } : {}) };
    const existing = await ctx.db.query("petPairing").first();
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert("petPairing", row);
    return { code, expiresAt: row.expiresAt };
  },
});

export type PairStart = {
  /** As shown and typed, XXXX-XXXX. */
  code: string;
  expiresAt: number;
  /** What the app scans: perry://pair?v=1&c=…&u=…&s=…&n=…; null while no address can reach this Perry (E3). */
  qr: string | null;
  /** The same as a picture, for Settings to show. */
  qrImage: string | null;
  /** Where the app will look for this Perry, best first. */
  urls: Array<{ url: string; via: "tailscale-https" | "tailscale" | "lan" }>;
  /** Those of them that answered Perry's own knock as the code was made: Settings shows the QR only once one has (E3). */
  answered?: string[];
  name: string;
  serverId: string;
  /** This computer's clock as the code was made, so the countdown runs on Perry's time, not the browser's (E22). */
  now: number;
};

/**
 * "Pair a phone or computer": a one-time code, for that kind of app when `kind` is given (any app without it), and the link holding it with this Perry's addresses (https through
 * `tailscale serve` first, then its Tailscale address, then its local network's), its id and its name. The link
 * never holds the owner's key (E74).
 */
export const pairStart = action({
  args: { key: v.string(), kind: v.optional(KINDS) },
  handler: async (ctx, args): Promise<PairStart> => {
    assertDashboardKey(args.key);
    const server = serverId();
    if (!server) throw new Error("Perry's server has not started yet.");
    const [{ code, expiresAt }, urls] = await Promise.all([ctx.runMutation(internal.devices.makeCode, args.kind ? { kind: args.kind } : {}), pairingUrls()]);
    const name = hostname();
    // Each address is tried once, briefly, as an app would (its /api/version): a QR naming only addresses that
    // don't answer would send a phone nowhere (E3). The app still gets every one, in order.
    const answers = await Promise.all(urls.map((url) => fetch(`${url.url}/api/version`, { signal: AbortSignal.timeout(1500), redirect: "manual" })
      .then((response) => response.ok, () => false)));
    const answered = urls.filter((_, index) => answers[index]).map((url) => url.url);
    const qr = urls.length ? pairingLink(code, urls.map((url) => url.url), server, name) : null;
    let qrImage: string | null = null;
    if (qr) {
      const QR = await import("qrcode");
      qrImage = await QR.toDataURL(qr, { errorCorrectionLevel: "M", margin: 1, width: 240 });
    }
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt, qr, qrImage, urls, answered, name, serverId: server, now: Date.now() };
  },
});

/** The code shown, taken back before anyone uses it. */
export const cancelPairing = mutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const existing = await ctx.db.query("petPairing").first();
    if (existing) await ctx.db.delete(existing._id);
    return null;
  },
});

const REDEEM_ERRORS = {
  expired: "That pairing code expired or was already used. Make a new one in Perry's Settings → Devices.",
  wrong: "That pairing code is wrong. Check it and try again.",
  closed: "Too many wrong codes were tried, so that one is closed. Make a new one in Perry's Settings → Devices.",
} as const;
/** How long a pairing asked again with the same code and request id still gets its device a key. */
const REDEEM_RETRY_MS = 5 * 60_000;
const KIND_ERROR = { phone: "That pairing code is for a phone.", desktop: "That pairing code is for a computer." } as const;

/**
 * A phone or desktop app pairing, with the code and nothing else: no dashboard key. Its key is given here once
 * and kept only as a hash. The same install pairing again (its `installId`) replaces its old row, so the list
 * never shows the same phone twice (E8). What went wrong is returned rather than thrown, so a wrong try is counted.
 */
export const redeem = mutation({
  args: {
    code: v.string(),
    name: v.string(),
    kind: KINDS,
    platform: v.optional(v.string()),
    appVersion: v.optional(v.string()),
    installId: v.optional(v.string()),
    /**
     * A random id the app makes for this pairing and keeps until it has its key. Asked again with the same code and
     * id within REDEEM_RETRY_MS (the first answer lost on the way), the same device is given a fresh key instead of
     * "this code was used": the key that never arrived stops working (lib/idempotency.ts).
     */
    requestId: v.optional(v.string()),
  },
  returns: v.union(
    v.object({ key: v.string(), device: v.id("petDevices"), name: v.string() }),
    v.object({ error: v.string(), reason: v.union(v.literal("expired"), v.literal("wrong"), v.literal("closed"), v.literal("kind")) }),
  ),
  handler: async (ctx, args) => {
    const installId = args.installId?.trim() || undefined;
    if (installId && installId.length > 128) throw new ArgumentError("installId is longer than 128 characters.");
    const requestId = args.requestId?.trim() || undefined;
    if (requestId && (requestId.length < 16 || requestId.length > 128)) throw new ArgumentError("requestId must be 16 to 128 characters.");
    const pairRequest = requestId ? await hashOf(`${requestId}\n${plainCode(args.code)}`) : undefined;
    if (pairRequest) {
      for (const device of await ctx.db.query("petDevices").collect()) {
        if (device.pairRequest !== pairRequest || device.kind !== args.kind || Date.now() - device.pairedAt > REDEEM_RETRY_MS) continue;
        const key = newKey(DEVICE_KEY_PREFIX);
        await ctx.db.patch(device._id, { keyHash: await hashOf(key), lastSeenAt: Date.now() });
        return { key, device: device._id, name: device.name };
      }
    }
    const made = (await ctx.db.query("petPairing").first())?.kind;
    const taken = await takePairingCode(ctx, args.code, args.kind);
    if (taken === "kind") return { error: `${KIND_ERROR[made ?? args.kind]} Make one for this ${args.kind === "phone" ? "phone" : "computer"} in Perry's Settings → Devices.`, reason: taken };
    if (taken !== true) return { error: REDEEM_ERRORS[taken], reason: taken };
    if (installId) {
      for (const old of await ctx.db.query("petDevices").withIndex("by_install", (q) => q.eq("installId", installId)).collect()) {
        if (isApp(old)) await forgetDevice(ctx, old._id, "That device paired again.");
      }
    }
    const key = newKey(DEVICE_KEY_PREFIX);
    const name = args.name.trim().slice(0, 80) || (args.kind === "phone" ? "Phone" : "Computer");
    const now = Date.now();
    const device = await ctx.db.insert("petDevices", {
      name,
      kind: args.kind,
      platform: args.platform?.trim().slice(0, 40) || undefined,
      appVersion: args.appVersion?.trim().slice(0, 40) || undefined,
      installId,
      ...(pairRequest ? { pairRequest } : {}),
      keyHash: await hashOf(key),
      pairedAt: now,
      lastSeenAt: now,
    });
    return { key, device, name };
  },
});

async function appDevice(ctx: MutationCtx, id: Id<"petDevices">) {
  const device = await ctx.db.get(id);
  if (!device || !isApp(device)) throw new ArgumentError("That device is not paired with Perry any more.");
  return device;
}

export const rename = mutation({
  args: { key: v.string(), id: v.id("petDevices"), name: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    await appDevice(ctx, args.id);
    const name = args.name.trim().slice(0, 80);
    if (!name) throw new ArgumentError("Give the device a name.");
    await ctx.db.patch(args.id, { name });
    return null;
  },
});

/** A device removed: its key, its dashboard sessions and its push tokens stop working at once (E6, E77). */
export const remove = mutation({
  args: { key: v.string(), id: v.id("petDevices") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    if (await ctx.db.get(args.id)) {
      await appDevice(ctx, args.id);
      await forgetDevice(ctx, args.id, "That device was removed from Perry.");
    }
    return null;
  },
});

/**
 * A device saying it is there, now and then (the apps on launch and every few minutes): when it was last seen,
 * and what version and platform it reports. Answers which device the key belongs to, or null for the owner's own.
 */
export const checkIn = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")), appVersion: v.optional(v.string()), platform: v.optional(v.string()) },
  returns: v.union(v.null(), v.object({ id: v.id("petDevices"), name: v.string(), kind: v.union(v.literal("pet"), v.literal("phone"), v.literal("desktop")) })),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    if (!args.device) return null;
    const device = await ctx.db.get(args.device);
    if (!device) return null;
    const now = Date.now();
    const appVersion = args.appVersion?.trim().slice(0, 40) || device.appVersion;
    const platform = args.platform?.trim().slice(0, 40) || device.platform;
    // Every write tells every open dashboard to look again, so a check-in that changes nothing shown stays quiet.
    if (now - (device.lastSeenAt ?? 0) >= CHECK_IN_EVERY_MS || appVersion !== device.appVersion || platform !== device.platform) {
      await ctx.db.patch(device._id, { lastSeenAt: now, appVersion, platform });
    }
    return { id: device._id, name: device.name, kind: device.kind ?? "pet" };
  },
});
