import { v } from "convex/values";
import { vFileDelivery } from "./schema";
import { internalMutation, internalQuery, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { assertDashboardKey } from "./lib/auth";
import { index, isLocalAttachment } from "./library";
import { authenticate } from "./runner";
import { fileHere } from "./lib/sync";
import { join } from "node:path";
import { HOME } from "../runner/home";
import { isVoiceNote } from "../lib/voice-note";

/**
 * Local media: chat files that stay on the owner's machine, wherever the agent
 * or the upload inbox put them. The row records the absolute path; the Next.js
 * server on that machine serves the file from there, by attachment id, and
 * only for rows that exist, so nothing unregistered is ever reachable.
 */
export const ABSOLUTE_PATH = /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/;

const TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg",
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json",
  avif: "image/avif", bmp: "image/bmp", heic: "image/heic", aac: "audio/aac", flac: "audio/flac", opus: "audio/ogg", oga: "audio/ogg",
  log: "text/plain", html: "text/html", htm: "text/html", xml: "application/xml", rtf: "application/rtf", zip: "application/zip",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function describePath(path: string, name?: string): { fileName: string; contentType: string } {
  const original = path.split(/[\\/]/).pop() || "file";
  const extension = original.includes(".") ? original.slice(original.lastIndexOf(".")) : "";
  const sourceExtension = extension.slice(1).toLowerCase();
  const contentType = Object.prototype.hasOwnProperty.call(TYPES, sourceExtension) ? TYPES[sourceExtension] : undefined;
  const fileName = name?.trim() || original;
  const namedExtension = fileName.includes(".") ? fileName.split(".").pop()!.toLowerCase() : "";
  const namedType = Object.prototype.hasOwnProperty.call(TYPES, namedExtension) ? TYPES[namedExtension] : undefined;
  const matches = contentType ? contentType === namedType : sourceExtension === namedExtension;
  return { fileName: extension && !matches ? fileName + extension : fileName, contentType: contentType ?? (!extension ? namedType : undefined) ?? "application/octet-stream" };
}

const attachmentShape = v.object({
  url: v.optional(v.string()),
  localPath: v.optional(v.string()),
  fileName: v.string(),
  contentType: v.string(),
});

/** Resolve a queued turn's files without exposing storage ids. Local files go by path. */
export const forTurn = internalQuery({
  args: {
    conversationId: v.id("conversations"),
    attachmentIds: v.array(v.id("chatAttachments")),
  },
  returns: v.array(attachmentShape),
  handler: async (ctx, args) => {
    const result: Array<{ url?: string; localPath?: string; fileName: string; contentType: string }> = [];
    for (const id of args.attachmentIds as Id<"chatAttachments">[]) {
      const row = await ctx.db.get(id);
      if (!row || row.conversationId !== args.conversationId || row.removedAt) continue;
      if (row.localPath && !row.storageId) {
        result.push({ url: `/api/runner/files/${row._id}`, fileName: row.fileName, contentType: row.contentType });
        continue;
      }
      const url = row.storageId ? await ctx.storage.getUrl(row.storageId) : null;
      if (url) result.push({ url, fileName: row.fileName, contentType: row.contentType });
    }
    return result;
  },
});

export const runnerAttachment = query({
  args: { token: v.string(), id: v.id("chatAttachments") },
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const attachment = await ctx.db.get(args.id);
    const chat = attachment ? await ctx.db.get(attachment.conversationId) : null;
    if (!attachment || attachment.removedAt || !attachment.localPath || chat?.codexRunnerId !== runner._id || !await isLocalAttachment(ctx, attachment)) return null;
    return { localPath: attachment.localPath, fileName: attachment.fileName, contentType: attachment.contentType };
  },
});

/** The voice notes among a message's files, and where their audio is on this computer. */
export const voiceNotes = internalQuery({
  args: { conversationId: v.id("conversations"), attachmentIds: v.array(v.id("chatAttachments")) },
  handler: async (ctx, args): Promise<Array<{ storageId?: Id<"_storage">; localPath?: string }>> => {
    const found: Array<{ storageId?: Id<"_storage">; localPath?: string }> = [];
    for (const id of args.attachmentIds) {
      const row = await ctx.db.get(id);
      if (!row || row.conversationId !== args.conversationId || row.removedAt || !isVoiceNote(row)) continue;
      if (row.storageId) found.push({ storageId: row.storageId });
      else if (row.localPath) found.push(await isLocalAttachment(ctx, row) ? { localPath: row.localPath } : {});
    }
    return found;
  },
});

/** A file downloaded from Telegram, stored and attached to the message it came with. */
export const attachStored = internalMutation({
  args: {
    conversationId: v.id("conversations"),
    messageKey: v.string(),
    storageId: v.id("_storage"),
    fileName: v.string(),
    contentType: v.string(),
    size: v.number(),
  },
  returns: v.id("chatAttachments"),
  handler: async (ctx, args) => {
    const id = await ctx.db.insert("chatAttachments", { ...args, createdAt: Date.now() });
    await index(ctx, id);
    return id;
  },
});

/** The local media server asks this before accepting an upload. */
export const canStoreLocally = query({
  args: { key: v.string() },
  returns: v.boolean(),
  handler: async (_ctx, args) => {
    assertDashboardKey(args.key);
    return true;
  },
});

/** Where a chat attachment lives, for the authenticated media server. */
export const localAttachment = query({
  args: { key: v.string(), id: v.string() },
  returns: v.union(v.null(), v.object({ localPath: v.string(), fileName: v.string(), contentType: v.string(), remote: v.optional(v.boolean()) })),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("chatAttachments", args.id);
    const row = id ? await ctx.db.get(id) : null;
    if (row?.storageId && !row.removedAt && await ctx.storage.getMetadata(row.storageId)) return { localPath: join(HOME, "storage", row.storageId), fileName: row.fileName, contentType: row.contentType };
    if (row?.localPath && !row.removedAt && await isLocalAttachment(ctx, row)) return { localPath: row.localPath, fileName: row.fileName, contentType: row.contentType };
    // Synced: a file another computer wrote, outside Perry's folders; the media server asks that computer for it.
    return row?.localPath && !row.removedAt && !fileHere(row._id, row.localPath) ? { localPath: "", fileName: row.fileName, contentType: row.contentType, remote: true } : null;
  },
});

/** Codex's share_file: show a file from the owner's machine in the reply to this turn. A look is the pet's picture of the screen (look_at_screen). */
export const shareFromTurn = internalMutation({
  args: { turnId: v.id("codexTurns"), path: v.string(), look: v.optional(v.boolean()), delivery: v.optional(vFileDelivery) },
  returns: v.object({ fileName: v.string(), contentType: v.string() }),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.turnId);
    if (!job || job.status !== "running" || job.stopRequested || job.stopped) throw new Error("This turn has ended or was stopped.");
    if ((args.delivery?.caption?.length ?? 0) > 1024) throw new Error("A WhatsApp caption must fit in 1024 characters.");
    if (!ABSOLUTE_PATH.test(args.path)) throw new Error("Give the file's absolute path.");
    const described = describePath(args.path);
    const mediaKey = `codex-${job._id}`;
    const existing = await ctx.db.query("chatAttachments")
      .withIndex("by_message", (q) => q.eq("conversationId", job.conversationId).eq("messageKey", mediaKey))
      .collect();
    if (!existing.some((row) => row.localPath === args.path)) {
      const id = await ctx.db.insert("chatAttachments", {
        conversationId: job.conversationId,
        messageKey: mediaKey,
        localPath: args.path,
        ...described,
        delivery: args.delivery,
        size: 0,
        createdAt: Date.now(),
      });
      await index(ctx, id, args.look ? { how: "look", from: "pet", by: "perry" } : {});
    }
    const attached = existing.find(row => row.localPath === args.path);
    if (attached && args.delivery) await ctx.db.patch(attached._id, { delivery: args.delivery });
    await ctx.db.patch(job._id, { mediaKey });
    return described;
  },
});

/** share_file with a Library item's id: the item's file, wherever it is, shown in the reply to this turn. */
export const shareFromLibrary = internalMutation({
  args: { turnId: v.id("codexTurns"), id: v.string(), delivery: v.optional(vFileDelivery) },
  returns: v.object({ fileName: v.string(), contentType: v.string() }),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.turnId);
    if (!job || job.status !== "running" || job.stopRequested || job.stopped) throw new Error("This turn has ended or was stopped.");
    if ((args.delivery?.caption?.length ?? 0) > 1024) throw new Error("A WhatsApp caption must fit in 1024 characters.");
    const chat = await ctx.db.get(job.conversationId);
    if (!chat || chat.contactId) throw new Error("A chat with someone else has no Library.");
    const itemId = ctx.db.normalizeId("library", args.id);
    const item = itemId ? await ctx.db.get(itemId) : null;
    if (!item) throw new Error("There is no Library item with that id; library_find shows them.");
    if (item.conversationId && (await ctx.db.get(item.conversationId))?.contactId) throw new Error("A chat with someone else has no Library.");
    const { fileName } = describePath(item.localPath ?? item.originPath ?? item.name, item.name);
    const mediaKey = `codex-${job._id}`;
    const existing = await ctx.db.query("chatAttachments")
      .withIndex("by_message", (q) => q.eq("conversationId", job.conversationId).eq("messageKey", mediaKey))
      .collect();
    const attached = existing.find((row) => row.libraryId ? row.libraryId === item._id : item.storageId ? row.storageId === item.storageId : Boolean(item.localPath && row.localPath === item.localPath));
    if (!attached) {
      const attachmentId = await ctx.db.insert("chatAttachments", {
        libraryId: item._id,
        conversationId: job.conversationId,
        messageKey: mediaKey,
        ...(item.storageId ? { storageId: item.storageId } : { localPath: item.localPath }),
        fileName,
        contentType: item.contentType,
        delivery: args.delivery,
        size: item.size,
        createdAt: Date.now(),
      });
      await index(ctx, attachmentId);
    }
    if (attached && (attached.fileName !== fileName || args.delivery)) await ctx.db.patch(attached._id, { fileName, ...(args.delivery ? { delivery: args.delivery } : {}) });
    await ctx.db.patch(job._id, { mediaKey });
    return { fileName, contentType: item.contentType };
  },
});

/** The message key of the files a run's steps link to: kept apart from every message's. */
export const stepsKey = (runId: string) => `steps-${runId}`;

/**
 * A picture of Perry's browser for a step in the chat (tools.ts, browser),
 * registered so the local media server serves it; its id goes in the step's
 * result. Kept apart from the reply's own files.
 */
export const attachPreview = internalMutation({
  args: { conversationId: v.id("conversations"), path: v.string() },
  returns: v.id("chatAttachments"),
  handler: async (ctx, args) => {
    if (!ABSOLUTE_PATH.test(args.path)) throw new Error("Give the picture's absolute path.");
    return await ctx.db.insert("chatAttachments", {
      conversationId: args.conversationId,
      messageKey: "steps",
      localPath: args.path,
      ...describePath(args.path),
      size: 0,
      createdAt: Date.now(),
    });
  },
});
