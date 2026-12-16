import { v } from "convex/values";
import { hostname } from "node:os";
import { ArgumentError } from "../server/validate";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { assertDashboardKey } from "./lib/auth";
import { listensOnNetwork, networkAccessHint, reachableAddresses } from "./lib/devices";
import { control, handle } from "./lib/sync";

/**
 * Settings → Devices → Sync: two-way sync between the owner's computers
 * (server/sync/engine.ts does the work; docs/multi-device-sync.md says how).
 * Each computer keeps a full copy and works on its own; changes flow both ways
 * whenever they can reach each other.
 */

export type SyncDeviceView = {
  device: string;
  name: string;
  platform?: string;
  here: boolean;
  /** Chosen as main, and whether it is the one doing main's work right now as this computer sees it. */
  main: boolean;
  actingMain: boolean;
  seenAt: number;
  /** It runs a version this one can't sync with, as far as is known here. An older one counts while it is off, too. */
  otherVersion: boolean;
  link: Pick<Doc<"syncLinks">, "state" | "detail" | "url" | "dials" | "heardAt" | "syncedAt" | "skewMs"> | null;
};

export type SyncView = {
  enabled: boolean;
  device: string | null;
  name: string;
  takeover: boolean;
  devices: SyncDeviceView[];
  pairing: { expiresAt: number } | null;
  addresses: Array<{ address: string; tailscale: boolean }>;
  port: number;
  loopbackOnly: boolean;
  notice: string | null;
  settled: boolean;
};

const thisName = () => hostname();

export const status = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<SyncView> => {
    assertDashboardKey(args.key);
    const sync = handle();
    const loopbackOnly = !listensOnNetwork();
    const base = {
      name: thisName(), addresses: loopbackOnly ? [] : reachableAddresses(), port: Number(process.env.PERRY_PORT ?? process.env.PORT ?? 7377), loopbackOnly,
      notice: sync ? safe(() => control().notice(), null) : null,
    };
    // Read so the view follows a code being used and links changing state.
    const links = await ctx.db.query("syncLinks").collect();
    if (!sync?.enabled()) return { ...base, enabled: false, device: sync?.device() ?? null, takeover: true, devices: [], pairing: safe(() => control().pairing(), null), settled: true };
    const me = sync.device();
    const settings = await ctx.db.query("syncSettings").first();
    const role = control().roleView();
    const rows = (await ctx.db.query("syncDevices").collect()).filter((row) => !row.removedAt);
    // This computer's own row is written as it joins; until it arrives here it is still listed.
    if (!rows.some((row) => row.device === me)) rows.unshift({ device: me, name: thisName(), platform: process.platform, home: "", schema: "", joinedAt: Date.now(), seenAt: Date.now() } as Doc<"syncDevices">);
    const schema = control().schema();
    const devices: SyncDeviceView[] = rows.map((row) => {
      const link = links.find((item) => item.device === row.device);
      return {
        device: row.device, name: row.device === me ? thisName() : link?.name ?? row.name, platform: row.platform, here: row.device === me,
        main: settings?.primary === row.device, actingMain: role.acting === row.device, seenAt: row.device === me ? Date.now() : Math.max(row.seenAt, link?.heardAt ?? 0),
        // Its row says which it ran when the two last synced. The link alone doesn't do: one that calls here stays "ok" once it is off.
        otherVersion: row.device !== me && (link?.state === "version" || (Boolean(row.schema) && row.schema !== schema)),
        link: link ? { state: link.state, detail: link.detail, url: link.url, dials: link.dials, heardAt: link.heardAt, syncedAt: link.syncedAt, skewMs: link.skewMs } : null,
      };
    });
    // A computer this one pairs with directly but whose own row has not arrived yet.
    for (const link of links) if (!devices.some((device) => device.device === link.device) && link.state !== "removed") {
      devices.push({ device: link.device, name: link.name, here: false, main: settings?.primary === link.device, actingMain: role.acting === link.device, seenAt: link.heardAt ?? 0, otherVersion: link.state === "version", link: { state: link.state, detail: link.detail, url: link.url, dials: link.dials, heardAt: link.heardAt, syncedAt: link.syncedAt, skewMs: link.skewMs } });
    }
    devices.sort((a, b) => Number(b.here) - Number(a.here) || a.name.localeCompare(b.name));
    return { ...base, enabled: true, device: me, takeover: settings?.takeover ?? true, devices, pairing: control().pairing(), settled: role.settled };
  },
});

function safe<T>(read: () => T, fallback: T): T {
  try { return read(); } catch { return fallback; }
}

/** A new pairing code for another computer, good once and for ten minutes; shown once. */
export const pair = mutation({
  args: { key: v.string() },
  handler: async (_ctx, args): Promise<{ code: string; expiresAt: number }> => {
    assertDashboardKey(args.key);
    if (!listensOnNetwork()) throw new ArgumentError(`Perry listens on this computer alone, so no other computer can reach it to sync. ${networkAccessHint()}`);
    return control().createPairing();
  },
});

export const cancelPairing = mutation({
  args: { key: v.string() },
  handler: async (_ctx, args) => {
    assertDashboardKey(args.key);
    control().cancelPairing();
    return null;
  },
});

/** Join another computer's sync group with its code: this computer's data is backed up, then replaced by the group's. */
export const join = action({
  args: { key: v.string(), code: v.string() },
  handler: async (_ctx, args): Promise<{ name: string }> => {
    assertDashboardKey(args.key);
    return await control().join(args.code.trim());
  },
});

export const remove = action({
  args: { key: v.string(), device: v.string() },
  handler: async (_ctx, args) => {
    assertDashboardKey(args.key);
    await control().remove(args.device);
    return null;
  },
});

export const leave = action({
  args: { key: v.string() },
  handler: async (_ctx, args) => {
    assertDashboardKey(args.key);
    await control().leave();
    return null;
  },
});

export const setAddress = action({
  args: { key: v.string(), device: v.string(), url: v.string() },
  handler: async (_ctx, args) => {
    assertDashboardKey(args.key);
    await control().setAddress(args.device, args.url.trim());
    return null;
  },
});

export const setPrimary = mutation({
  args: { key: v.string(), device: v.string() },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const known = await ctx.db.query("syncDevices").withIndex("by_device", (q) => q.eq("device", args.device)).first();
    if (!known || known.removedAt) throw new ArgumentError("That computer is not in this sync group.");
    await settingsPatch(ctx, { primary: args.device });
    return null;
  },
});

export const setTakeover = mutation({
  args: { key: v.string(), takeover: v.boolean() },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    await settingsPatch(ctx, { takeover: args.takeover });
    return null;
  },
});

async function settingsPatch(ctx: MutationCtx, patch: Partial<Pick<Doc<"syncSettings">, "primary" | "takeover">>) {
  const row = await ctx.db.query("syncSettings").first();
  if (row) await ctx.db.patch(row._id, { ...patch, updatedAt: Date.now() });
  else await ctx.db.insert("syncSettings", { primary: patch.primary ?? handle()!.device(), takeover: patch.takeover ?? true, updatedAt: Date.now() });
}

// --- For the engine -------------------------------------------------------------------

export const roleState = internalQuery({
  args: {},
  handler: async (ctx) => ({
    settings: await ctx.db.query("syncSettings").first(),
    devices: (await ctx.db.query("syncDevices").collect()).map((row) => ({ device: row.device, seenAt: row.seenAt, removedAt: row.removedAt, home: row.home })),
  }),
});

/**
 * This computer in the group: its row, written by itself; on the computer that
 * starts a group, the settings naming it main; and its own pet as a pet device
 * (failure-cases.md, 34), with this computer's pet rows from before sync moved
 * onto it. Null when another computer removed this one: only starting a group or
 * joining one again (`starts`, `joins`) brings it back, never a restart (40).
 */
export const prepareDevice = internalMutation({
  args: { device: v.string(), name: v.string(), platform: v.string(), home: v.string(), schema: v.string(), starts: v.boolean(), joins: v.optional(v.boolean()), runnerToken: v.optional(v.string()) },
  handler: async (ctx, args): Promise<Id<"petDevices"> | null> => {
    const now = Date.now();
    const row = await ctx.db.query("syncDevices").withIndex("by_device", (q) => q.eq("device", args.device)).first();
    if (row?.removedAt && !args.starts && !args.joins) return null;
    const fields = { name: args.name.slice(0, 80), platform: args.platform, home: args.home, schema: args.schema, seenAt: now, removedAt: undefined };
    if (row) await ctx.db.patch(row._id, fields);
    else await ctx.db.insert("syncDevices", { device: args.device, joinedAt: now, ...fields });
    if (args.starts && !(await ctx.db.query("syncSettings").first())) await ctx.db.insert("syncSettings", { primary: args.device, takeover: true, updatedAt: now });
    if (args.runnerToken) {
      const runner = await ctx.db.query("runners").withIndex("by_token", (q) => q.eq("token", args.runnerToken!)).first();
      if (runner && runner.device !== args.device) await ctx.db.patch(runner._id, { device: args.device });
    }
    const keyHash = `local:${args.device}`;
    let pet = await ctx.db.query("petDevices").withIndex("by_key_hash", (q) => q.eq("keyHash", keyHash)).first();
    if (!pet) {
      const id = await ctx.db.insert("petDevices", { name: args.name.slice(0, 80), platform: args.platform, keyHash, pairedAt: now, host: args.device });
      pet = (await ctx.db.get(id))!;
    }
    if (args.starts) {
      for (const presence of await ctx.db.query("petPresence").collect()) if (!presence.device) await ctx.db.patch(presence._id, { device: pet._id });
      for (const look of await ctx.db.query("screenLooks").collect()) if (!look.device && !look.turnId && look.status === "asked") await ctx.db.patch(look._id, { device: pet._id });
      for (const meeting of await ctx.db.query("meetings").collect()) if (!meeting.device && (meeting.status === "asked" || meeting.status === "listening")) await ctx.db.patch(meeting._id, { device: pet._id });
    }
    return pet._id;
  },
});

export const heartbeat = internalMutation({
  args: { device: v.string(), schema: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.query("syncDevices").withIndex("by_device", (q) => q.eq("device", args.device)).first();
    if (row && !row.removedAt) await ctx.db.patch(row._id, { seenAt: Date.now(), schema: args.schema, name: args.name.slice(0, 80) });
    return null;
  },
});

export const markRemoved = internalMutation({
  args: { device: v.string(), by: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.query("syncDevices").withIndex("by_device", (q) => q.eq("device", args.device)).first();
    if (row && !row.removedAt) await ctx.db.patch(row._id, { removedAt: Date.now() });
    const settings = await ctx.db.query("syncSettings").first();
    if (settings?.primary === args.device && args.by !== args.device) await ctx.db.patch(settings._id, { primary: args.by, updatedAt: Date.now() });
    const pet = await ctx.db.query("petDevices").withIndex("by_key_hash", (q) => q.eq("keyHash", `local:${args.device}`)).first();
    if (pet) await ctx.db.delete(pet._id);
    return null;
  },
});

const vLinkState = v.union(v.literal("connecting"), v.literal("ok"), v.literal("catching-up"), v.literal("offline"), v.literal("version"), v.literal("clock"), v.literal("removed"), v.literal("error"));

export const report = internalMutation({
  args: { device: v.string(), name: v.string(), url: v.optional(v.string()), dials: v.boolean(), state: vLinkState, detail: v.optional(v.string()), heardAt: v.optional(v.number()), syncedAt: v.optional(v.number()), skewMs: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const row = await ctx.db.query("syncLinks").withIndex("by_device", (q) => q.eq("device", args.device)).first();
    const fields = { ...args, detail: args.detail?.slice(0, 300) };
    if (row) await ctx.db.patch(row._id, fields);
    else await ctx.db.insert("syncLinks", fields);
    return null;
  },
});

export const forgetLinks = internalMutation({
  args: { device: v.optional(v.string()) },
  handler: async (ctx, args) => {
    for (const row of await ctx.db.query("syncLinks").collect()) if (!args.device || row.device === args.device) await ctx.db.delete(row._id);
    return null;
  },
});

/** The computer holding WhatsApp's session: a link connected before sync was on, held by the computer running it. */
export const holdWhatsApp = internalMutation({
  args: { device: v.string() },
  handler: async (ctx, args) => {
    const link = await ctx.db.query("whatsappLink").first();
    if (link && !link.device) await ctx.db.patch(link._id, { device: args.device });
    return null;
  },
});

/** Whether any document still names this file, before a copy of it from another computer is let go. */
export const pathReferenced = internalQuery({
  args: { path: v.string() },
  handler: async (ctx, args): Promise<boolean> => Boolean(
    await ctx.db.query("library").withIndex("by_path", (q) => q.eq("localPath", args.path)).first()
    ?? await ctx.db.query("chatAttachments").withIndex("by_path", (q) => q.eq("localPath", args.path)).first(),
  ),
});
