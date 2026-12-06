import { lookForPhoneApp } from "../server/phone-app";
import { internal } from "./_generated/api";
import { internalAction, internalQuery } from "./_generated/server";

/** Getting the iPhone app's updates (server/phone-app.ts): only for an owner with an iPhone, and not at every tick. */
const EVERY_MS = 10 * 60_000;
let lookedAt = 0;

export const wanted = internalQuery({
  args: {},
  handler: async (ctx): Promise<boolean> => (await ctx.db.query("petDevices").collect()).some((device) => device.kind === "phone" && !device.platform?.toLowerCase().startsWith("android")),
});

export const tick = internalAction({
  args: {},
  handler: async (ctx) => {
    if (Date.now() - lookedAt < EVERY_MS || !(await ctx.runQuery(internal.phoneApp.wanted, {}))) return null;
    lookedAt = Date.now();
    await lookForPhoneApp();
    return null;
  },
});
