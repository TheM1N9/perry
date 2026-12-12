import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";
import { settleNotices, topicName } from "./lib/notices";

/** What a connected app is called, and what Perry can't do for the owner while it needs reconnecting. */
const APPS: Record<string, { name: string; lost: string }> = {
  gmail: { name: "Gmail", lost: "I can't watch your inbox for you" },
  googlecalendar: { name: "Google Calendar", lost: "I can't watch your calendar for you" },
  outlook: { name: "Outlook", lost: "I can't watch your mail and calendar for you" },
};
const nameOf = (toolkit: string) => APPS[toolkit]?.name ?? (toolkit ? toolkit[0].toUpperCase() + toolkit.slice(1) : "A connected app");

/** Health belongs to one provider account, never to a toolkit as a whole. */
export const read = internalQuery({
  args: { accounts: v.array(v.object({ accountId: v.string(), toolkit: v.string() })) },
  handler: async (ctx, args): Promise<Record<string, number>> => {
    const result: Record<string, number> = {};
    for (const account of args.accounts) {
      const row = await ctx.db.query("connectorHealth").withIndex("by_account", (q) => q.eq("accountId", account.accountId).eq("toolkit", account.toolkit)).first();
      if (row?.authExpiredAt !== undefined) result[account.accountId] = row.authExpiredAt;
    }
    return result;
  },
});

/** Start times order concurrent observations: an older failure cannot overwrite
 * a newer successful reconnect. Successful observations retain only that clock. */
export const observe = internalMutation({
  args: { accountId: v.string(), toolkit: v.string(), startedAt: v.number(), expired: v.boolean() },
  handler: async (ctx, args) => {
    const row = await ctx.db.query("connectorHealth").withIndex("by_account", (q) => q.eq("accountId", args.accountId).eq("toolkit", args.toolkit)).first();
    // A successful observation wins a millisecond tie. A delayed failure at
    // that same clock must not re-mark an already recovered account.
    if (row && (row.observedAt > args.startedAt || (row.observedAt === args.startedAt && (args.expired || row.authExpiredAt === undefined)))) return null;
    const fields = { observedAt: args.startedAt, authExpiredAt: args.expired ? args.startedAt : undefined };
    if (row) await ctx.db.patch(row._id, fields);
    else await ctx.db.insert("connectorHealth", { accountId: args.accountId, toolkit: args.toolkit, ...fields });
    const topic = topicName(`connector-${args.accountId}`);
    if (args.expired && row?.authExpiredAt === undefined) {
      // The account just stopped working, once for each time (not for each failed read after it): the key is when it began.
      const who = (await ctx.db.query("connectorAccounts").withIndex("by_account", (q) => q.eq("accountId", args.accountId)).first())?.identity;
      const app = APPS[args.toolkit];
      await ctx.scheduler.runAfter(0, internal.notify.notice, {
        kind: "health", key: `connector:${args.accountId}:expired:${args.startedAt}`, topic, actions: [{ kind: "open", label: "Reconnect", to: "apps" }],
        text: `Your ${nameOf(args.toolkit)}${who ? ` (${who})` : ""} needs reconnecting. Until then ${app?.lost ?? "I can't use it"}. Reconnect it in Connectors.`,
      });
    } else if (!args.expired && row?.authExpiredAt !== undefined) {
      // Reconnected: a notice still waiting for quiet hours or a call is let go, and one that went out is answered.
      const closures = await settleNotices(ctx, new Set([topic]), () => `Your ${nameOf(args.toolkit)} is connected again.`);
      for (const closure of closures) await ctx.scheduler.runAfter(0, internal.notify.notice, { kind: "news", ...closure });
    }
    return null;
  },
});

export const forget = internalMutation({
  args: { accountId: v.string(), toolkit: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.query("connectorHealth").withIndex("by_account", (q) => q.eq("accountId", args.accountId).eq("toolkit", args.toolkit)).first();
    if (row) await ctx.db.delete(row._id);
    return null;
  },
});
