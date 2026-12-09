import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { anywhereAvailable, isEndpointId, relayList } from "./lib/anywhere";
import { ArgumentError } from "../server/validate";

/**
 * Reaching Perry from anywhere, without Tailscale or an account: a paired
 * phone dials this computer by its public key over iroh, directly where the
 * networks allow it and through a relay where they don't. Off until the owner
 * turns it on. This file is what is set and shown; server/anywhere.ts follows
 * it and runs the worker that answers phones.
 *
 * Only a phone whose own iroh key is on its device (`endpoint`) gets an
 * answer, with that device's key alone (server/devices.ts). Changing anything
 * here is the owner's: a paired device is refused (DEVICE_DENIED).
 */

export type AnywhereView = {
  /** This computer can do it: not an Intel Mac, which has no library for it yet. */
  available: boolean;
  on: boolean;
  /** "starting" until a relay has been reached, and again whenever none can be. */
  state: "off" | "starting" | "on" | "problem";
  /** What is wrong, while the state is "problem"; Perry keeps trying. */
  problem: string | null;
  /** The relays set in place of iroh's public ones. */
  relays: string[] | null;
};

/** For Settings → Devices. */
export const status = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<AnywhereView> => {
    assertDashboardKey(args.key);
    const available = anywhereAvailable();
    const row = await ctx.db.query("anywhere").first();
    const on = available && row?.on === true;
    const state = on ? row.state ?? "starting" : "off";
    return { available, on, state, problem: state === "problem" ? row?.problem ?? null : null, relays: row?.relays ?? null };
  },
});

async function change(ctx: MutationCtx, fields: Partial<Omit<Doc<"anywhere">, "_id" | "_creationTime">>) {
  const row = await ctx.db.query("anywhere").first();
  if (row) await ctx.db.patch(row._id, fields);
  else await ctx.db.insert("anywhere", { on: false, ...fields });
}

/** What the worker last said is no longer so: it starts again. */
const STARTING = { state: undefined, problem: undefined };

/** On or off. Off, the worker stops and every phone connected this way is cut off. */
export const set = mutation({
  args: { key: v.string(), on: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    if (args.on && !anywhereAvailable()) throw new ArgumentError("Not available on Intel Macs yet.");
    if ((await ctx.db.query("anywhere").first())?.on !== args.on) await change(ctx, { on: args.on, ...STARTING });
    return null;
  },
});

/** Which relays to use; null for iroh's public ones. */
export const setRelays = mutation({
  args: { key: v.string(), relays: v.union(v.null(), v.array(v.string())) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const list = args.relays && relayList(args.relays);
    if (list && "problem" in list) throw new ArgumentError(list.problem);
    await change(ctx, { relays: list?.relays, ...STARTING });
    return null;
  },
});

/**
 * A new private key for this computer, when the old one may have been read: whoever has it could answer phones as
 * this Perry. Phones know this computer by it, so each has to scan a new code.
 */
export const replaceKey = mutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    // server/anywhere.ts makes the new one as it finds none.
    await change(ctx, { key: undefined, endpoint: undefined, ...STARTING });
    return null;
  },
});

/** What server/anywhere.ts follows: the settings, the sealed key, and the phones to let in. */
export const follow = internalQuery({
  args: {},
  handler: async (ctx) => {
    const row = await ctx.db.query("anywhere").first();
    const phones = (await ctx.db.query("petDevices").collect()).flatMap((device): Array<[string, string]> => device.endpoint ? [[device.endpoint, device._id]] : []);
    return { on: row?.on === true, relays: row?.relays ?? null, key: row?.key ?? null, state: row?.state ?? null, phones };
  },
});

/** From server/anywhere.ts: the key it made, sealed. */
export const keepKey = internalMutation({
  args: { sealed: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await change(ctx, { key: args.sealed, endpoint: undefined, ...STARTING });
    return null;
  },
});

/** From server/anywhere.ts: how the worker is doing. */
export const report = internalMutation({
  args: { endpoint: v.optional(v.string()), state: v.optional(v.union(v.literal("starting"), v.literal("on"), v.literal("problem"))), problem: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    // Nothing to say of one never turned on.
    if (!await ctx.db.query("anywhere").first()) return null;
    await change(ctx, {
      ...(args.endpoint ? { endpoint: args.endpoint } : {}),
      ...(args.state ? { state: args.state === "starting" ? undefined : args.state, problem: args.problem } : {}),
    });
    return null;
  },
});

/**
 * A paired device's iroh key, which lets it in from anywhere: one device's at a time. Internal, for pairing to use
 * once the owner has allowed the device: a device never sets its own, as its Perry key may have crossed a home
 * network unencrypted, and a thief could turn that into access from anywhere.
 */
export const bind = internalMutation({
  args: { device: v.id("petDevices"), endpoint: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const device = await ctx.db.get(args.device);
    if (!device || (device.kind !== "phone" && device.kind !== "desktop")) throw new ArgumentError("That device is not paired with Perry any more.");
    if (!isEndpointId(args.endpoint)) throw new ArgumentError("That is not an iroh public key.");
    for (const other of await ctx.db.query("petDevices").collect()) {
      if (other.endpoint === args.endpoint && other._id !== device._id) await ctx.db.patch(other._id, { endpoint: undefined });
    }
    await ctx.db.patch(device._id, { endpoint: args.endpoint });
    return null;
  },
});
