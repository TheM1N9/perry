import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { PHOTO_LIMIT, photoType } from "./lib/avatar";
import { downloadSmallFile, profilePhoto, TelegramError } from "./lib/telegram";

/**
 * Pictures for People (Settings → People): each person's own photo on WhatsApp or Telegram when they have one
 * the app lets Perry see, else a picture generated from their id (components/dashboard/person-avatar.tsx). The owner
 * can upload another, pick another generated one, or go back to theirs.
 *
 * A photo is copied into Perry's storage and shown from there, never linked to, so nobody's server learns when
 * the owner looks. Each is asked for again now and then: one they removed or hid goes here too. Only the people
 * People lists (not the whole address book) have one kept, the most recent KEEP of them; the rest are let go.
 */

type Contact = Doc<"contacts">;
type Avatar = NonNullable<Contact["avatar"]>;

/** How many people's fetched photos are kept, the most recently active first. */
const KEEP = 200;
/** How many photos one run fetches, and how long a claimed one waits before it is tried again. */
const BATCH = 5;
const LEASE_MS = 10 * 60_000;
const HOUR = 3_600_000;
/** When to look again: a photo after a week, none after three days, a failure after six hours. */
const AGAIN = { photo: 7 * 24 * HOUR, none: 3 * 24 * HOUR, failed: 6 * HOUR } as const;
const UPLOAD_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const vMessenger = v.union(v.literal("telegram"), v.literal("whatsapp"));

/** What the dashboard draws: a stored picture's address, and the seed of the generated one under or instead of it. */
export type AvatarView = { src?: string; seed: string };

/** The picture that shows for someone: an upload they chose, else their photo, else the generated one. */
export function avatarView(contact: Contact): AvatarView {
  const avatar = contact.avatar;
  const seed = avatar?.seed ? `${contact._id}:${avatar.seed}` : contact._id;
  const stored = avatar?.show === "upload" ? avatar.upload : avatar?.show === "generated" ? undefined : avatar?.photo;
  // Not signed: the dashboard's session reads it, and an id that never changes lets the browser keep it.
  return { seed, ...(stored ? { src: `/api/backend/storage/${stored}` } : {}) };
}

async function drop(ctx: MutationCtx, id: Id<"_storage"> | undefined) {
  if (id) await ctx.storage.delete(id).catch(() => {});
}

/** Delete a stored picture whose saving failed, unless it was saved after all and only the answer was lost. */
async function dropUnsaved(ctx: MutationCtx, id: Id<"contacts">, storageId: Id<"_storage">) {
  const avatar = (await ctx.db.get(id))?.avatar;
  if (avatar?.photo !== storageId && avatar?.upload !== storageId) await drop(ctx, storageId);
}

/** Write a contact's avatar, leaving out what is unset so an empty one goes. */
async function setAvatar(ctx: MutationCtx, contact: Contact, avatar: Avatar) {
  const kept = Object.fromEntries(Object.entries(avatar).filter(([, value]) => value !== undefined)) as Avatar;
  await ctx.db.patch(contact._id, { avatar: Object.keys(kept).length ? kept : undefined });
}

/**
 * The next few people whose photo is due on one app, each held for a while so a run that dies is not retried at
 * once. People past the KEEP most recent lose their fetched photo here.
 */
export const claimPhotos = internalMutation({
  args: { channel: vMessenger, limit: v.optional(v.number()) },
  returns: v.array(v.object({ id: v.id("contacts"), externalId: v.string(), kind: v.union(v.literal("person"), v.literal("group")) })),
  handler: async (ctx, args) => {
    const now = Date.now();
    const shown: Contact[] = [];
    for (const status of ["allowed", "pending", "blocked"] as const) {
      shown.push(...await ctx.db.query("contacts").withIndex("by_status", (q) => q.eq("status", status)).collect());
    }
    shown.sort((a, b) => b.updatedAt - a.updatedAt);
    for (const contact of shown.slice(KEEP)) {
      if (!contact.avatar?.photo && contact.avatar?.nextCheck === undefined) continue;
      await drop(ctx, contact.avatar.photo);
      await setAvatar(ctx, contact, { ...contact.avatar, photo: undefined, nextCheck: undefined });
    }
    const due = shown.slice(0, KEEP)
      .filter((contact) => contact.channel === args.channel && (contact.avatar?.nextCheck ?? 0) <= now)
      .slice(0, Math.max(1, Math.min(args.limit ?? BATCH, 20)));
    for (const contact of due) await setAvatar(ctx, contact, { ...contact.avatar, nextCheck: now + LEASE_MS });
    return due.map((contact) => ({ id: contact._id, externalId: contact.externalId, kind: contact.kind }));
  },
});

/**
 * What asking the app for someone's photo found: a photo, now stored; none (the app says it is removed, hidden, or
 * never set), which lets go of the one kept; or a failure, a file that is no picture among them, which keeps it and
 * tries again later. The same photo again keeps the stored copy, so its address and the browser's copy of it stay.
 */
export const setPhoto = internalMutation({
  args: { id: v.id("contacts"), outcome: v.union(v.literal("photo"), v.literal("none"), v.literal("failed")), storageId: v.optional(v.id("_storage")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const contact = await ctx.db.get(args.id);
    if (!contact || (args.outcome === "photo" && !args.storageId)) { await drop(ctx, args.storageId); return null; }
    const avatar = contact.avatar ?? {};
    const nextCheck = Date.now() + AGAIN[args.outcome];
    if (args.outcome === "failed") { await drop(ctx, args.storageId); await setAvatar(ctx, contact, { ...avatar, nextCheck }); return null; }
    if (args.outcome === "none") { await drop(ctx, avatar.photo); await drop(ctx, args.storageId); await setAvatar(ctx, contact, { ...avatar, photo: undefined, nextCheck }); return null; }
    const [before, after] = await Promise.all([avatar.photo ? ctx.storage.getMetadata(avatar.photo) : null, ctx.storage.getMetadata(args.storageId!)]);
    if (before && after && before.sha256 === after.sha256) { await drop(ctx, args.storageId); await setAvatar(ctx, contact, { ...avatar, nextCheck }); return null; }
    await drop(ctx, avatar.photo);
    await setAvatar(ctx, contact, { ...avatar, photo: args.storageId, nextCheck });
    return null;
  },
});

/** A fetched photo that was stored, but that setPhoto then failed to save. */
export const discardPhoto = internalMutation({
  args: { id: v.id("contacts"), storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => { await dropUnsaved(ctx, args.id, args.storageId); return null; },
});

/** Telegram: the photos due, through the Bot API, every few minutes (crons.ts). Nothing happens without a bot. */
export const refreshTelegram = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const token: string | null = await ctx.runQuery(internal.secrets.get, { name: "TELEGRAM_BOT_TOKEN" });
    if (!token) return null;
    const due = await ctx.runMutation(internal.avatars.claimPhotos, { channel: "telegram" });
    for (const contact of due) {
      let outcome: "photo" | "none" | "failed" = "failed";
      let storageId: Id<"_storage"> | undefined;
      try {
        const found = await profilePhoto(token, contact.externalId, contact.kind).catch((error: unknown) => {
          // A user or chat the bot cannot see is as good as no photo.
          if (error instanceof TelegramError && (error.code === 400 || error.code === 403)) return null;
          throw error;
        });
        if (!found) outcome = "none";
        else if ((found.size ?? 0) <= PHOTO_LIMIT) {
          const bytes = await downloadSmallFile(token, found.fileId, PHOTO_LIMIT);
          const type = photoType(bytes);
          if (type) { storageId = await ctx.storage.store(new Blob([bytes as BlobPart], { type })); outcome = "photo"; }
        }
      } catch {
        // They may well have a photo: the one kept stays, and it is tried again later.
      }
      try {
        await ctx.runMutation(internal.avatars.setPhoto, { id: contact.id, outcome, ...(storageId ? { storageId } : {}) });
      } catch (error) {
        console.error(`[perry] Telegram photos: ${String(error)}`);
        if (storageId) await ctx.runMutation(internal.avatars.discardPhoto, { id: contact.id, storageId });
      }
    }
    return null;
  },
});

/**
 * The owner changing someone's picture: an upload (sent first to an address from dashboard.generateUploadUrl),
 * another generated one, or back to theirs. An upload replaced or put away is deleted.
 */
export const editForDashboard = mutation({
  args: { key: v.string(), id: v.id("contacts"), change: v.union(v.literal("upload"), v.literal("shuffle"), v.literal("reset")), storageId: v.optional(v.id("_storage")) },
  // A refusal is answered, not thrown: a throw would roll back deleting the upload it refuses.
  returns: v.union(v.null(), v.object({ error: v.string() })),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const contact = await ctx.db.get(args.id);
    if (!contact || contact.channel === "people") { await drop(ctx, args.storageId); return { error: "That person is no longer here." }; }
    const avatar = contact.avatar ?? {};
    if (args.change === "upload") {
      const stored = args.storageId ? await ctx.storage.getMetadata(args.storageId) : null;
      if (!stored) return { error: "The upload could not be found. Choose the picture again." };
      if (stored.size > PHOTO_LIMIT || !UPLOAD_TYPES.has(stored.contentType ?? "")) {
        await drop(ctx, args.storageId);
        return { error: "Choose a JPEG, PNG or WebP picture under 1 MB." };
      }
      if (avatar.upload !== args.storageId) await drop(ctx, avatar.upload);
      await setAvatar(ctx, contact, { ...avatar, upload: args.storageId, show: "upload" });
      return null;
    }
    await drop(ctx, avatar.upload);
    await drop(ctx, args.storageId);
    await setAvatar(ctx, contact, args.change === "shuffle"
      ? { ...avatar, upload: undefined, seed: (avatar.seed ?? 0) + 1, show: "generated" }
      : { ...avatar, upload: undefined, seed: undefined, show: undefined });
    return null;
  },
});

/** An upload that editForDashboard then failed to save. */
export const discardUpload = mutation({
  args: { key: v.string(), id: v.id("contacts"), storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    await dropUnsaved(ctx, args.id, args.storageId);
    return null;
  },
});
