"use node";

import { v } from "convex/values";
import { action, internalAction } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { HOME } from "../runner/home";
import * as store from "../pet/voices.js";

/**
 * Remembering who is who by voice, on THIS computer only. The voiceprints (pet/voices.js) are a few hundred numbers in
 * a file under ~/.perry/voices: they are not in the database, so they are not synced to the phone or the cloud, never
 * sent to an engine or put in a transcript. The pet and this server read them from the same folder.
 */
const DIR = process.env.PERRY_VOICES_DIR ?? store.voicesDir(HOME);

/** A speaker was named (or claimed as the owner's own): their voice in that meeting is kept under the name. */
export const remember = internalAction({
  args: { id: v.id("meetings"), speaker: v.string(), name: v.optional(v.string()), previous: v.optional(v.string()) },
  handler: async (_ctx, args): Promise<null> => {
    const print = store.readMeeting(DIR, args.id)?.speakers?.[args.speaker];
    if (!print) return null;
    // A name fixed (a typo) must not leave the same voice under both: the old one goes if this meeting is all it was learned from.
    if (args.previous && args.previous.toLowerCase() !== args.name?.toLowerCase()) {
      const old = Object.entries(store.readVoices(DIR).people).find(([name]) => name.toLowerCase() === args.previous!.toLowerCase());
      if (old && old[1].seconds <= print.seconds * 1.05 + 1) store.forget(DIR, args.previous);
    }
    if (args.name) store.remember(DIR, args.name, print);
    else store.rememberOwner(DIR, print);
    return null;
  },
});

/** The meeting is gone: so are its voiceprints. */
export const dropMeeting = internalAction({
  args: { id: v.id("meetings") },
  handler: async (_ctx, args): Promise<null> => {
    store.dropMeeting(DIR, args.id);
    return null;
  },
});

/** Who is remembered, without their voiceprints. */
export const voices = action({
  args: { key: v.string() },
  handler: async (_ctx, args): Promise<{ owner: { seconds: number; at: number } | null; people: Array<{ name: string; seconds: number; at: number }> }> => {
    assertDashboardKey(args.key);
    return store.listVoices(DIR);
  },
});

/** Forget one person, or (no name) the owner's own voice. */
export const forgetVoice = action({
  args: { key: v.string(), name: v.optional(v.string()) },
  handler: async (_ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    if (args.name) store.forget(DIR, args.name);
    else store.forget(DIR, "", { owner: true });
    return null;
  },
});

/** Forget everyone, and the voices kept from past meetings. */
export const forgetAllVoices = action({
  args: { key: v.string() },
  handler: async (_ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    store.forgetAll(DIR);
    return null;
  },
});
