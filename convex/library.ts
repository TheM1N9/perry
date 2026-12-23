import { rmSync, statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { scheduler } from "node:timers/promises";
import { fileHere, handle as anySyncHandle, sync as syncHandle } from "./lib/sync";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { kindOf, LIBRARY_MOST, libraryFileUrl, previewOf, SINCE, type LibraryBy, type LibraryFrom, type LibraryHow, type LibraryKind, type LibrarySince } from "./lib/library";
import { ABSOLUTE_PATH, describePath } from "./media";
import { contains, countRows } from "./lib/rows";
import { vLibraryFrom, vLibraryKind } from "./schema";
import { HOME, PATHS, readRunnerConfig } from "../runner/home";
import { associate, workspaceSafe } from "./lib/workspace";

/**
 * The Library (issue #216): every file the owner gave Perry and every file
 * Perry made, in one place, without a second copy of any of them.
 *
 * Files already live in three places: the uploads folder (what the owner
 * attaches in the web app or the pet, and the pet's looks at the screen),
 * Perry's storage (what comes in on Telegram and WhatsApp, and what a
 * Telegram chat was sent), and wherever Perry saved something on this
 * computer (generated images and browser screenshots in his files folder,
 * files he shared or wrote). chatAttachments ties each to the chat message it
 * came with. The `library` table indexes them: one row per file, keyed by its
 * path or storage id, with who made it and where it came from, which a chat
 * row alone cannot say once a file is in two chats (a branch) or none (one
 * Perry wrote into his folder without sharing it).
 *
 * It is kept up as files are attached (index, called where chatAttachments
 * rows are made), filled from what was there before (backfill, when Perry
 * starts: once, then only what was made since), and from the files folder (sync: at start, every ten
 * minutes and when the Library is opened), which also lets go of files that
 * are no longer on this computer.
 *
 * Left out on purpose: the small pictures of Perry's browser for the chat's
 * steps (steps/, the newest 300 kept), which belong to their steps; files a
 * step changed outside Perry's files folder (the owner's own code and
 * documents); and anything from a chat with someone else, which stays in that
 * chat. Deleting an item deletes the file when it is in Perry's own folders
 * (uploads, files, storage) and leaves one elsewhere where it is; either way
 * every chat that showed it says it was removed.
 */

type Hint = { by?: LibraryBy; from?: LibraryFrom; how?: LibraryHow };

/** Whether `path` is inside `dir`. */
export function within(path: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(path));
  return Boolean(rel) && !rel.startsWith("..") && !isAbsolute(rel);
}

/** Perry's own folders: a file in them is his to delete. */
export const ours = (path: string) => within(path, PATHS.uploads) || within(path, PATHS.files);

/** The file's size on this computer, or null when it is not here. */
function sizeHere(path: string): number | null {
  try {
    const info = statSync(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

/** Where a chat's files came from, as the Library's filter says it. */
function fromChat(chat: Doc<"conversations">): LibraryFrom {
  return chat.jobId ? "job" : chat.taskId ? "task" : chat.channel;
}

export async function localRunnerId(ctx: QueryCtx): Promise<Id<"runners"> | undefined> {
  const token = readRunnerConfig().token;
  const runner = token ? await ctx.db.query("runners").withIndex("by_token", q => q.eq("token", token)).first() : null;
  return runner && !runner.revoked ? runner._id : undefined;
}
async function producerRunner(ctx: QueryCtx, row: Pick<Doc<"chatAttachments">, "messageKey" | "conversationId" | "originRunnerId">): Promise<Id<"runners"> | undefined> {
  if (row.originRunnerId) return row.originRunnerId;
  if (row.messageKey.startsWith("codex-")) {
    const id = ctx.db.normalizeId("codexTurns", row.messageKey.slice(6));
    return id ? (await ctx.db.get(id))?.runnerId : undefined;
  }
  if (row.messageKey.startsWith("steps-")) {
    const id = ctx.db.normalizeId("runs", row.messageKey.slice(6));
    const turns = id ? await ctx.db.query("codexTurns").withIndex("by_run", q => q.eq("runId", id)).collect() : [];
    const runner = turns[0]?.runnerId;
    return runner && turns.every(turn => turn.runnerId === runner && turn.conversationId === row.conversationId) ? runner : undefined;
  }
  return await localRunnerId(ctx);
}
/** Only the computer that set the file's location can drop an item for being missing. */
function ownFile(id: Id<"library">): boolean {
  const any = anySyncHandle();
  if (any && !any.enabled()) return !any.foreign(id);
  const handle = syncHandle();
  if (!handle) return true;
  const writer = handle.writerOf(id, "localPath");
  return !writer || writer === handle.device();
}

export async function isLocalAttachment(ctx: QueryCtx, row: Pick<Doc<"chatAttachments">, "messageKey" | "libraryId" | "conversationId" | "originRunnerId"> & { _id?: Id<"chatAttachments">; localPath?: string; screenshot?: Doc<"chatAttachments">["screenshot"] }): Promise<boolean> {
  // Synced, a path another computer wrote is never read here (lib/sync.ts, fileHere): the same path could be another file.
  if (row._id && row.localPath && !fileHere(row._id, row.localPath)) return false;
  // One in Perry's own folders is copied to every synced computer (or fetched when opened), whichever computer made it.
  if (row.localPath && syncHandle()?.mirrored(row.localPath)) return true;
  // The pet always uploads here, even for a turn whose engine runs elsewhere.
  if (row.screenshot && row.localPath && within(row.localPath, PATHS.uploads)) return true;
  if (row.libraryId) {
    const item = await ctx.db.get(row.libraryId);
    if (!item) return false;
    return item.originRunnerId ? item.originRunnerId === await localRunnerId(ctx) : Boolean(item.localPath) && fileHere(item._id, item.localPath!);
  }
  if (!row.originRunnerId && !row.messageKey.startsWith("codex-") && !row.messageKey.startsWith("steps-")) return true;
  const runner = await producerRunner(ctx, row);
  return Boolean(runner && runner === await localRunnerId(ctx));
}
async function byOrigin(ctx: QueryCtx, runner: Id<"runners">, path: string) {
  return await ctx.db.query("library").withIndex("by_origin", q => q.eq("originRunnerId", runner).eq("originPath", path)).first();
}
async function byPath(ctx: QueryCtx, path: string) {
  const local = await ctx.db.query("library").withIndex("by_path", (q) => q.eq("localPath", path)).first();
  if (local) return local;
  const runner = await localRunnerId(ctx);
  return runner ? await byOrigin(ctx, runner, path) : null;
}
async function byStorage(ctx: QueryCtx, id: Id<"_storage">) {
  return await ctx.db.query("library").withIndex("by_storage", (q) => q.eq("storageId", id)).first();
}

/** The pet's pictures of the screen are named so (components/pet/chat.tsx, keepPicture). */
const PET_PICTURE = /^screen-\d{4}-\d\d-\d\d/;

/**
 * Put a chat's file in the Library, once: a file already there (the same
 * path, or the same stored file) is not added again, though one the folder
 * scan found first gains the chat it came from. Nothing from a chat with
 * someone else, no step picture, and no file this computer does not have.
 */
export async function index(ctx: MutationCtx, id: Id<"chatAttachments">, hint: Hint = {}, looks?: Set<string>): Promise<void> {
  const row = await ctx.db.get(id);
  if (!row || row.removedAt || (!row.localPath && !row.storageId)) return;
  // A temporary desktop frame belongs only to the live chat, including during a Library rebuild.
  if (row.screenshot && !row.screenshot.kept) return;
  if (row.messageKey === "steps") return;
  const chat = await ctx.db.get(row.conversationId);
  if (!chat || chat.contactId) return;
  const written = row.messageKey.startsWith("steps-");
  if (written && !(row.localPath && within(row.localPath, PATHS.files))) return;

  const localRunner = row.localPath ? await localRunnerId(ctx) : undefined;
  const linked = row.libraryId ? await ctx.db.get(row.libraryId) : null;
  if (row.libraryId && !linked) return;
  const sourceRunner = row.screenshot ? localRunner : linked ? linked.originRunnerId ?? (linked.localPath ? localRunner : undefined) : await producerRunner(ctx, row);
  const localSource = await isLocalAttachment(ctx, row);
  if (!workspaceSafe(row.localPath, row.fileName, localSource)) return;
  const originPath = linked?.originPath ?? linked?.localPath ?? row.localPath;
  const origin = originPath && sourceRunner ? { originPath, originRunnerId: sourceRunner } : {};
  const existing = linked
    ?? (row.localPath && sourceRunner ? await byOrigin(ctx, sourceRunner, row.localPath) : null)
    ?? (row.localPath && localSource ? await byPath(ctx, row.localPath) : null)
    ?? (row.storageId ? await byStorage(ctx, row.storageId) : null);
  const perry = written || row.messageKey.startsWith("codex-");
  const look = hint.how === "look" || Boolean(row.localPath && looks?.has(row.localPath));
  const how: LibraryHow = hint.how ?? (look ? "look"
    : written ? "written"
    : !perry ? "upload"
    : !row.localPath || within(row.localPath, join(PATHS.files, "generated")) ? "generated"
    : within(row.localPath, PATHS.files) && /^browser-/.test(basename(row.localPath)) ? "screenshot"
    : "shared");
  const source = {
    from: hint.from ?? (look || (!perry && PET_PICTURE.test(row.fileName)) ? "pet" : fromChat(chat)),
    conversationId: chat._id,
    messageKey: row.messageKey,
    ...(chat.projectId ? { projectId: chat.projectId } : {}),
    ...(chat.jobId ? { jobId: chat.jobId } : {}),
    ...(chat.taskId ? { taskId: chat.taskId } : {}),
  };
  if (existing) {
    if (row.libraryId !== existing._id || (row.localPath && !row.originPath)) await ctx.db.patch(row._id, { libraryId: existing._id, ...(row.localPath ? { originPath: row.localPath } : {}) });
    if (origin.originPath && !existing.originPath) await ctx.db.patch(existing._id, origin);
    if (!existing.conversationId) {
      // Only folder discoveries gain new provenance; attributed files just regain a chat link.
      await ctx.db.patch(existing._id, existing.how === "folder"
        ? { ...source, by: hint.by ?? (perry || look ? "perry" : "owner"), how }
        : { conversationId: chat._id, messageKey: row.messageKey, projectId: chat.projectId, jobId: chat.jobId, taskId: chat.taskId });
    }
    await associate(ctx, existing, chat, { role: written ? "working" : perry ? "output" : "input", provenance: perry ? "produced" : "uploaded", messageKey: row.messageKey }, !written);
    return;
  }
  const size = row.localPath && localSource ? sizeHere(row.localPath) : row.size;
  if (size === null) return;
  const name = row.fileName || describePath(row.localPath ?? "file").fileName;
  const libraryId = await ctx.db.insert("library", {
    name,
    contentType: row.contentType,
    kind: kindOf(row.contentType, name),
    size,
    ...(row.storageId ? { storageId: row.storageId } : row.localPath && localSource ? { localPath: row.localPath } : {}),
    ...origin,
    by: hint.by ?? (perry || look ? "perry" : "owner"),
    how,
    ...source,
    search: name.toLowerCase(),
    createdAt: row.createdAt,
  });
  await ctx.db.patch(row._id, { libraryId, ...(row.localPath ? { originPath: row.localPath } : {}) });
  const item = await ctx.db.get(libraryId);
  if (item) await associate(ctx, item, chat, { role: written ? "working" : perry ? "output" : "input", provenance: perry ? "produced" : "uploaded", messageKey: row.messageKey });
}

/** Index a chat's file as it is attached (media.ts, codex.ts, dashboard.ts). */
export const indexAttachment = internalMutation({
  args: { id: v.id("chatAttachments") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await index(ctx, args.id);
    return null;
  },
});

/** A file on this computer put in the Library by itself: a browser screenshot, or one Perry added with library_add. */
export async function addLocal(ctx: MutationCtx, args: { path: string; how: LibraryHow; by: LibraryBy; conversationId?: Id<"conversations">; name?: string; role?: Doc<"workspaceFiles">["role"]; versionOf?: Id<"library">; versionLabel?: string }) {
  if (!ABSOLUTE_PATH.test(args.path)) throw new Error("Give the file's absolute path.");
  const size = sizeHere(args.path);
  if (size === null) throw new Error("There is no file at that path on this computer.");
  const chat = args.conversationId ? await ctx.db.get(args.conversationId) : null;
  if (chat?.contactId) throw new Error("A chat with someone else has no Library.");
  const existing = await byPath(ctx, args.path);
  if (existing) {
    if (args.versionOf && existing.versionOf !== args.versionOf) throw new Error("Save each version at a different path.");
    if (chat) await associate(ctx, existing, chat, { role: args.role ?? "output", provenance: "produced" });
    return existing._id;
  }
  const previous = args.versionOf ? await ctx.db.get(args.versionOf) : null;
  if (args.versionOf) {
    const member = chat ? await ctx.db.query("workspaceFiles").withIndex("by_item", (q) => q.eq("conversationId", chat._id).eq("libraryId", args.versionOf!)).first() : null;
    if (!previous || !member) throw new Error("The previous version must belong to this conversation.");
    if (await ctx.db.query("library").withIndex("by_version", (q) => q.eq("versionOf", previous._id)).first()) throw new Error("Register the next version from the latest result.");
  }
  const described = describePath(args.path, args.name);
  const label = args.name?.trim() || described.fileName;
  const extension = label.lastIndexOf(".") > 0 ? label.slice(label.lastIndexOf(".")) : "";
  const suffix = extension.length > 1 && extension.length < 200 ? extension : "";
  const name = label.length > 200 && suffix ? label.slice(0, 200 - suffix.length).replace(/[\uD800-\uDBFF]$/, "") + suffix : label.slice(0, 200).replace(/[\uD800-\uDBFF]$/, "");
  const id = await ctx.db.insert("library", {
    name,
    contentType: described.contentType,
    kind: kindOf(described.contentType, name),
    size,
    localPath: args.path,
    by: args.by,
    how: args.how,
    from: chat ? fromChat(chat) : "folder",
    ...(chat ? { conversationId: chat._id } : {}),
    ...(chat?.projectId ? { projectId: chat.projectId } : {}),
    ...(chat?.jobId ? { jobId: chat.jobId } : {}),
    ...(chat?.taskId ? { taskId: chat.taskId } : {}),
    search: name.toLowerCase(),
    createdAt: Date.now(),
    ...(previous ? { versionOf: previous._id, versionRoot: previous.versionRoot ?? previous._id } : {}),
    ...(args.versionLabel ? { versionLabel: args.versionLabel.slice(0, 80) } : {}),
    role: args.role ?? (args.by === "owner" ? "input" : "output"),
  });
  const item = await ctx.db.get(id);
  if (item && chat) await associate(ctx, item, chat, { role: args.role ?? "output", provenance: "produced" });
  return id;
}

export const add = internalMutation({
  args: {
    path: v.string(),
    how: v.union(v.literal("added"), v.literal("screenshot")),
    by: v.union(v.literal("owner"), v.literal("perry")),
    conversationId: v.optional(v.id("conversations")),
    name: v.optional(v.string()),
    role: v.optional(v.union(v.literal("input"), v.literal("output"), v.literal("working"))),
    versionOf: v.optional(v.id("library")),
    versionLabel: v.optional(v.string()),
  },
  returns: v.id("library"),
  handler: async (ctx, args) => await addLocal(ctx, args),
});

/** Raised when the fill below reads or writes something new, so every chat file and item is read once more. */
const FILL_VERSION = 1;
/** Rows a batch reads: a few milliseconds, so whatever else is asked meanwhile is hardly held up. */
const FILL_BATCH = 100;

/**
 * The next rows of a table in the order they were made, after `after` (-1: from the first), and where they end. Every
 * row of the batch's last moment is in it, so none made at the same moment falls between two batches.
 */
async function rowsAfter<T extends "library" | "chatAttachments">(ctx: QueryCtx, table: T, after: number, size: number, unlinked = false): Promise<{ rows: Doc<T>[]; end: number; done: boolean }> {
  type Range = { eq(field: string, value: unknown): Range; gt(field: string, value: unknown): Range };
  type Rows = { withIndex(name: string, range: (q: Range) => Range): { take(n: number): Promise<Doc<T>[]>; collect(): Promise<Doc<T>[]> } };
  const rowsWhere = (range: (q: Range) => Range) => (ctx.db as unknown as { query(table: string): Rows }).query(table)
    .withIndex(unlinked ? "by_library" : "by_creation_time", (q) => range(unlinked ? q.eq("libraryId", undefined) : q));
  const taken = await rowsWhere((q) => q.gt("_creationTime", after)).take(size);
  const last = taken.at(-1)?._creationTime;
  if (last === undefined || taken.length < size) return { rows: taken, end: last ?? after, done: true };
  const ties = await rowsWhere((q) => q.eq("_creationTime", last)).collect();
  return { rows: [...taken.filter((row) => row._creationTime < last), ...ties], end: last, done: false };
}

const vFill = v.object({ files: v.number(), items: v.number() });

export const filled = internalQuery({
  args: {},
  returns: vFill,
  handler: async (ctx) => {
    // Synced, another computer's files can arrive long after they were made, behind any mark: all are read, in the same small batches.
    if (syncHandle()) return { files: -1, items: -1 };
    const fill = (await ctx.db.query("installation").first())?.libraryFill;
    return fill?.version === FILL_VERSION ? { files: fill.files, items: fill.items } : { files: -1, items: -1 };
  },
});

export const setFilled = internalMutation({
  args: { to: vFill },
  returns: v.null(),
  handler: async (ctx, args) => {
    const install = await ctx.db.query("installation").first();
    if (install) await ctx.db.patch(install._id, { libraryFill: { version: FILL_VERSION, ...args.to } });
    return null;
  },
});

const vStep = v.object({ end: v.number(), done: v.boolean(), added: v.number() });

/** A batch of the chats' files, indexed; `unlinked`, of those not in the Library alone. */
export const fillFiles = internalMutation({
  args: { after: v.number(), unlinked: v.optional(v.boolean()) },
  returns: vStep,
  handler: async (ctx, args) => {
    const { rows, end, done } = await rowsAfter(ctx, "chatAttachments", args.after, FILL_BATCH, args.unlinked);
    // What the pet looked at is only asked of a file that is not in the Library yet.
    const looks = new Set<string>();
    for (const { libraryId, localPath } of rows) {
      if (!libraryId && localPath && await ctx.db.query("screenLooks").withIndex("by_path", (q) => q.eq("path", localPath)).first()) looks.add(localPath);
    }
    const before = await countRows(ctx.db.query("library"));
    for (const row of rows) await index(ctx, row._id, {}, looks);
    return { end, done, added: await countRows(ctx.db.query("library")) - before };
  },
});

/** A batch of the Library's items: a kind that was not known when it was added, and the chat it belongs to. */
export const fillItems = internalMutation({
  args: { after: v.number() },
  returns: vStep,
  handler: async (ctx, args) => {
    const { rows, end, done } = await rowsAfter(ctx, "library", args.after, FILL_BATCH);
    for (let item of rows) {
      if (item.contentType === "application/octet-stream") {
        const { contentType } = describePath(item.localPath ?? item.originPath ?? item.name, item.name);
        if (contentType !== item.contentType) {
          const kind = kindOf(contentType, item.name);
          await ctx.db.patch(item._id, { contentType, kind });
          for (const association of await ctx.db.query("workspaceFiles").withIndex("by_library", q => q.eq("libraryId", item._id)).collect()) {
            if (association.kind !== kind) await ctx.db.patch(association._id, { kind });
          }
          item = { ...item, contentType, kind };
        }
      }
      const chat = item.conversationId ? await ctx.db.get(item.conversationId) : null;
      if (chat && item.how !== "folder") await associate(ctx, item, chat, {
        role: item.role ?? (item.how === "written" ? "working" : item.by === "owner" ? "input" : "output"),
        provenance: item.by === "owner" ? "uploaded" : "produced", messageKey: item.messageKey,
      });
    }
    return { end, done, added: 0 };
  },
});

/**
 * Every chat file from before the Library, indexed; what is indexed already is left as it is. Run when Perry starts:
 * the first time over everything, then over what was made since the last start (a file copied to another chat is only
 * indexed here) and what is still not in the Library (a file that was away then may be back). In batches with a pause between, so the dashboard is never held up by it; where it got to is kept
 * once it is through, so one cut short starts over, which changes nothing twice.
 */
export const backfill = internalAction({
  args: {},
  returns: v.number(),
  handler: async (ctx): Promise<number> => {
    const from: { files: number; items: number } = await ctx.runQuery(internal.library.filled, {});
    let added = 0;
    const through = async (after: number, batch: (after: number) => Promise<{ end: number; done: boolean; added: number }>) => {
      for (;;) {
        const step = await batch(after);
        added += step.added;
        after = step.end;
        if (step.done) return after;
        await scheduler.yield();
      }
    };
    if (from.files >= 0) await through(-1, (after) => ctx.runMutation(internal.library.fillFiles, { after, unlinked: true }));
    const files = await through(from.files, (after) => ctx.runMutation(internal.library.fillFiles, { after }));
    const items = await through(from.items, (after) => ctx.runMutation(internal.library.fillItems, { after }));
    if (files !== from.files || items !== from.items) await ctx.runMutation(internal.library.setFilled, { to: { files, items } });
    return added;
  },
});

const vFound = v.object({ path: v.string(), size: v.number(), at: v.number() });

/** Files found in Perry's files folder that nothing put in the Library: his, from his folder. */
export const addFound = internalMutation({
  args: { files: v.array(vFound) },
  returns: v.number(),
  handler: async (ctx, args) => {
    let added = 0;
    for (const file of args.files) {
      if (await byPath(ctx, file.path)) continue;
      const { fileName, contentType } = describePath(file.path);
      await ctx.db.insert("library", {
        name: fileName, contentType, kind: kindOf(contentType, fileName), size: file.size, localPath: file.path,
        by: "perry", how: "folder", from: "folder", search: fileName.toLowerCase(), createdAt: file.at,
      });
      added++;
    }
    return added;
  },
});

/** Items a page of the check below reads. */
const SYNC_PAGE = 500;

type SyncPage = { known: string[]; check: Array<{ id: Id<"library">; localPath: string }>; end: number; done: boolean };

/** A page of the Library for the check below: `known`, the files of this computer in it (as byPath finds them), and `check`, the locations to look at outside a transaction. */
export const syncItems = internalQuery({
  args: { after: v.number() },
  handler: async (ctx, args): Promise<SyncPage> => {
    const { rows, end, done } = await rowsAfter(ctx, "library", args.after, SYNC_PAGE);
    const runner = await localRunnerId(ctx);
    return {
      end, done,
      known: rows.flatMap((item) => [...(item.localPath ? [item.localPath] : []), ...(item.originPath && runner && item.originRunnerId === runner ? [item.originPath] : [])]),
      check: rows.flatMap((item) => item.localPath && !item.storageId && ours(item.localPath) && ownFile(item._id) ? [{ id: item._id, localPath: item.localPath }] : []),
    };
  },
});

/** Let go of library rows whose files sync found missing. */
export const dropMissing = internalMutation({
  // These references can disappear before cleanup runs. Compare them with the current row in the transaction.
  args: { missing: v.array(v.object({ id: v.string(), localPath: v.string() })) },
  returns: v.number(),
  handler: async (ctx, args) => {
    let dropped = 0;
    for (const { id: candidate, localPath } of args.missing) {
      const id = ctx.db.normalizeId("library", candidate);
      if (!id) continue;
      const row = await ctx.db.get(id);
      // Changed since it was found missing (another computer pointed it at another file): left as it is.
      if (!row || row.storageId || row.localPath !== localPath || !ours(localPath) || !ownFile(id) || sizeHere(localPath) !== null) continue;
      // A scoped artifact remains inspectable and recoverable when its host/file is unavailable.
      if (await ctx.db.query("workspaceFiles").withIndex("by_library", (q) => q.eq("libraryId", id)).first()) continue;
      await ctx.db.delete(id);
      dropped++;
    }
    return dropped;
  },
});

/** How many files are asked about at once: the disk answers off this thread, and the answers come in small groups. */
const STATS_AT_ONCE = 32;

/** Each of `items` through `look`, a few at a time, with a pause between. */
async function inGroups<T, R>(items: T[], look: (item: T) => Promise<R>): Promise<R[]> {
  const found: R[] = [];
  for (let at = 0; at < items.length; at += STATS_AT_ONCE) found.push(...await Promise.all(items.slice(at, at + STATS_AT_ONCE).map(look)));
  return found;
}

/** Whether there is no file at `path` on this computer, asked without holding anything up. */
const gone = (path: string) => stat(/*turbopackIgnore: true*/ path).then((info) => !info.isFile(), () => true);

/** The files in Perry's files folder: not its hidden folders, and no more than enough. */
async function walk(dir: string, depth = 0, found: string[] = []): Promise<string[]> {
  if (depth > 6 || found.length >= 5000) return found;
  let entries: import("node:fs").Dirent[];
  try { entries = await readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true }); } catch { return found; }
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path, depth + 1, found);
    else if (entry.isFile()) found.push(path);
    if (found.length >= 5000) break;
  }
  return found;
}

let refreshedAt = 0;
/** Bring the Library up to date with the files folder, and let go of what is gone. */
export const sync = internalAction({
  args: { startup: v.optional(v.boolean()) },
  returns: v.object({ added: v.number(), dropped: v.number() }),
  handler: async (ctx, args): Promise<{ added: number; dropped: number }> => {
    // An early visit can replace the startup scan. Startup must not throttle
    // the first visit, which may discover files added since launch.
    if (args.startup && Date.now() - refreshedAt < 30_000) return { added: 0, dropped: 0 };
    // The Library's own list first, a page at a time: a folder with nothing new then asks the database nothing per file.
    const known = new Set<string>();
    let dropped = 0;
    for (let after = -1, done = false; !done;) {
      const page: SyncPage = await ctx.runQuery(internal.library.syncItems, { after });
      for (const path of page.known) known.add(path);
      // An external path or missing storage record can be a reference imported from another computer.
      const looked = await inGroups(page.check, async ({ id, localPath }) => await gone(localPath) ? [{ id, localPath }] : []);
      const missing = looked.flat();
      if (missing.length) dropped += await ctx.runMutation(internal.library.dropMissing, { missing });
      ({ end: after, done } = page);
      // Let pending dashboard requests run between pages, also when no file was asked about.
      await scheduler.yield();
    }
    const fresh = (await walk(PATHS.files)).filter((path) => !known.has(path));
    let added = 0;
    for (let at = 0; at < fresh.length; at += 100) {
      if (at) await scheduler.yield();
      const files = (await inGroups(fresh.slice(at, at + 100), (path) => stat(/*turbopackIgnore: true*/ path)
        .then((info) => [{ path, size: info.size, at: Math.round(info.mtimeMs) }], () => []))).flat(); // gone between listing and stat
      if (files.length) added += await ctx.runMutation(internal.library.addFound, { files });
    }
    return { added, dropped };
  },
});

/** The Library was opened: bring it up to date, at most every half a minute. */
export const refresh = action({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    assertDashboardKey(args.key);
    if (Date.now() - refreshedAt < 30_000) return null;
    refreshedAt = Date.now();
    await ctx.runAction(internal.library.sync, {});
    return null;
  },
});

// --- What the dashboard and Perry's tools read -----------------------------------------------

export type LibraryItem = {
  id: Id<"library">;
  name: string;
  contentType: string;
  kind: LibraryKind;
  size: number;
  by: LibraryBy;
  from: LibraryFrom;
  how: LibraryHow;
  createdAt: number;
  url: string;
  /** Where it came from, as a link: its chat, or a schedule or task's chat; none when that is gone. */
  source: { label: string; href?: string };
  project?: { id: Id<"projects">; name: string };
};

export type LibraryDetail = LibraryItem & {
  preview: ReturnType<typeof previewOf>;
  /** Where the file is on this computer; none for one in Perry's storage. */
  path?: string;
  /** Deleting it deletes the file (it is in Perry's own folders); otherwise the file stays where it is. */
  deletes: boolean;
};

const vFilter = {
  kind: v.optional(vLibraryKind),
  by: v.optional(v.union(v.literal("owner"), v.literal("perry"))),
  /** One of where it came from, "project" for any project's, or a project's id. */
  from: v.optional(v.union(vLibraryFrom, v.literal("project"), v.id("projects"))),
  since: v.optional(v.union(v.literal("today"), v.literal("week"), v.literal("month"), v.literal("year"))),
  /** Words in its name. */
  query: v.optional(v.string()),
};
type Filter = { kind?: LibraryKind; by?: LibraryBy; from?: LibraryFrom | "project" | Id<"projects">; since?: LibrarySince; query?: string };

async function view(ctx: QueryCtx, item: Doc<"library">, names: Map<string, string | null>, chat: Doc<"conversations"> | null): Promise<LibraryItem> {
  const name = async (id: string | undefined, read: () => Promise<string | null>) => {
    if (!id) return null;
    if (!names.has(id)) names.set(id, await read());
    return names.get(id) ?? null;
  };
  const job = await name(item.jobId, async () => (await ctx.db.get(item.jobId!))?.name ?? null);
  const task = await name(item.taskId, async () => (await ctx.db.get(item.taskId!))?.title ?? null);
  const project = await name(item.projectId, async () => (await ctx.db.get(item.projectId!))?.name ?? null);
  const label = item.from === "folder" ? "Perry's files folder"
    : job ?? task ?? (chat ? chat.title?.trim() || "Chat" : "Chat deleted");
  return {
    id: item._id, name: item.name, contentType: item.contentType, kind: item.kind, size: item.size, by: item.by, from: item.from,
    how: item.how, createdAt: item.createdAt, url: libraryFileUrl(item._id),
    source: { label, ...(chat ? { href: `/chat/${chat._id}` } : {}) },
    ...(item.projectId && project ? { project: { id: item.projectId, name: project } } : {}),
  };
}

/** The Library's items, newest first, as filtered; never anything of a chat with someone else. `more`: there are older ones. */
async function listed(ctx: QueryCtx, filter: Filter, limit = LIBRARY_MOST): Promise<{ items: LibraryItem[]; more: boolean }> {
  const since = filter.since ? Date.now() - SINCE[filter.since] * 86_400_000 : 0;
  const words = (filter.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const names = new Map<string, string | null>();
  // Many files come from one chat: each chat is read once.
  const chats = new Map<string, Doc<"conversations"> | null>();
  const items: LibraryItem[] = [];
  const rows = ctx.db.query("library").withIndex("by_listing", (q) => q.gte("createdAt", since)).order("desc").filter((q) => q.and(
    ...(filter.kind ? [q.eq(q.field("kind"), filter.kind)] : []),
    ...(filter.by ? [q.eq(q.field("by"), filter.by)] : []),
    ...(!filter.from ? [] : filter.from === "project" ? [contains(q, "projectId", "")] // any: SQLite then skips the ones without
      : filter.from in FROM_SET ? [q.eq(q.field("from"), filter.from as LibraryFrom)] : [q.eq(q.field("projectId"), filter.from as Id<"projects">)]),
    ...words.map((word) => contains(q, "search", word)),
  ));
  for await (const item of rows) {
    const id = item.conversationId;
    if (id && !chats.has(id)) chats.set(id, await ctx.db.get(id));
    const chat = id ? chats.get(id) ?? null : null;
    // A chat with someone else never puts a file here; this keeps it so whatever wrote the row.
    if (chat?.contactId) continue;
    if (items.length >= limit) return { items, more: true };
    items.push(await view(ctx, item, names, chat));
  }
  return { items, more: false };
}
const FROM_SET: Record<string, true> = { web: true, telegram: true, whatsapp: true, pet: true, job: true, task: true, folder: true };

const KIND_SET: Record<string, true> = { image: true, document: true, media: true, other: true };

/** The Library page's items, by the filters in its address; one it does not know is left out, rather than refused. */
export const list = query({
  args: {
    key: v.string(), kind: v.optional(v.string()), by: v.optional(v.string()), from: v.optional(v.string()), since: v.optional(v.string()), query: v.optional(v.string()),
    /** How many, newest first; unset (the phone app, which filters what it has), as many as a list gives. */
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { key, limit, ...asked }): Promise<{ items: LibraryItem[]; more: boolean; total: number; projects: Array<{ id: Id<"projects">; name: string }> }> => {
    assertDashboardKey(key);
    const project = asked.from ? ctx.db.normalizeId("projects", asked.from) : null;
    const filter: Filter = {
      ...(asked.kind && KIND_SET[asked.kind] ? { kind: asked.kind as LibraryKind } : {}),
      ...(asked.by === "owner" || asked.by === "perry" ? { by: asked.by } : {}),
      ...(asked.from && (FROM_SET[asked.from] || asked.from === "project") ? { from: asked.from as LibraryFrom | "project" } : project ? { from: project } : {}),
      ...(asked.since && asked.since in SINCE ? { since: asked.since as LibrarySince } : {}),
      ...(asked.query?.trim() ? { query: asked.query } : {}),
    };
    const { items, more } = await listed(ctx, filter, limit === undefined ? undefined : Math.min(Math.max(Math.floor(limit), 1), LIBRARY_MOST));
    const total = await countRows(ctx.db.query("library"));
    const projects = (await ctx.db.query("projects").collect()).map((project) => ({ id: project._id, name: project.name }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    return { items, more, total, projects };
  },
});

export const get = query({
  args: { key: v.string(), id: v.string() },
  handler: async (ctx, args): Promise<LibraryDetail | null> => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("library", args.id);
    const item = id ? await ctx.db.get(id) : null;
    const chat = item?.conversationId ? await ctx.db.get(item.conversationId) : null;
    if (!item || chat?.contactId) return null;
    return {
      ...await view(ctx, item, new Map(), chat),
      preview: previewOf(item.contentType, item.name),
      ...(item.localPath ? { path: item.localPath } : {}),
      deletes: !item.localPath || ours(item.localPath),
    };
  },
});

/** Where an item's file is, for the local media server (app/api/media/library). */
export const file = query({
  args: { key: v.string(), id: v.string() },
  returns: v.union(v.null(), v.object({ path: v.union(v.string(), v.null()), name: v.string(), contentType: v.string(), remote: v.optional(v.boolean()) })),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const id = ctx.db.normalizeId("library", args.id);
    const item = id ? await ctx.db.get(id) : null;
    if (!item || (item.conversationId && (await ctx.db.get(item.conversationId))?.contactId)) return null;
    const path = item.storageId ? join(HOME, "storage", item.storageId) : item.localPath && fileHere(item._id, item.localPath) ? item.localPath : null;
    // Synced: on another computer, outside Perry's folders; the media server asks that computer for it.
    if (!path && item.localPath) return { path: null, remote: true, name: describePath(item.localPath, item.name).fileName, contentType: item.contentType };
    return path ? { path, name: describePath(item.localPath ?? item.originPath ?? path, item.name).fileName, contentType: item.contentType } : null;
  },
});

/** For Perry's tools: the owner's Library as filtered, never from a chat with someone else. */
export const find = internalQuery({
  args: { ...vFilter, limit: v.optional(v.number()), conversationId: v.optional(v.id("conversations")) },
  handler: async (ctx, { limit, conversationId, ...filter }): Promise<Array<LibraryItem & { path?: string }>> => {
    const chat = conversationId ? await ctx.db.get(conversationId) : null;
    if (chat?.contactId) return [];
    const { items } = await listed(ctx, filter, Math.min(Math.max(limit ?? 20, 1), 100));
    return await Promise.all(items.map(async (item) => {
      const row = await ctx.db.get(item.id);
      const path = row?.storageId ? join(HOME, "storage", row.storageId) : row?.localPath;
      return { ...item, ...(path ? { path } : {}) };
    }));
  },
});

// --- Deleting ----------------------------------------------------------------------------------

async function attachmentsOf(ctx: QueryCtx, item: Doc<"library">): Promise<Doc<"chatAttachments">[]> {
  const rows = [
    ...await ctx.db.query("chatAttachments").withIndex("by_library", q => q.eq("libraryId", item._id)).collect(),
    ...(item.localPath ? await ctx.db.query("chatAttachments").withIndex("by_path", q => q.eq("localPath", item.localPath)).collect() : []),
    ...(item.storageId ? await ctx.db.query("chatAttachments").withIndex("by_storage", q => q.eq("storageId", item.storageId)).collect() : []),
  ];
  const found: Doc<"chatAttachments">[] = [];
  for (const row of new Map(rows.map(row => [row._id, row])).values()) {
    if (row.libraryId && row.libraryId !== item._id) continue;
    if (!row.libraryId && row.localPath && !await isLocalAttachment(ctx, row)) continue;
    found.push(row);
  }
  return found;
}

/**
 * Take an item out of the Library and out of every chat that showed it: each
 * of those chats keeps the file's name, marked removed. A stored copy is
 * deleted here; the caller deletes a file on disk when it is in Perry's own
 * folders, and says where it is otherwise.
 */
export const forget = internalMutation({
  args: { id: v.id("library") },
  returns: v.union(v.null(), v.object({ path: v.optional(v.string()), deletes: v.boolean() })),
  handler: async (ctx, args) => {
    const item = await ctx.db.get(args.id);
    if (!item) return null;
    if (item.conversationId && (await ctx.db.get(item.conversationId))?.contactId) throw new Error("A chat with someone else has no Library.");
    const rows = await attachmentsOf(ctx, item);
    const stored = new Set<Id<"_storage">>(item.storageId ? [item.storageId] : []);
    const at = Date.now();
    for (const row of rows) {
      if (row.storageId) stored.add(row.storageId);
      if (!row.removedAt) await ctx.db.patch(row._id, { ...(row.localPath && !row.originPath ? { originPath: row.localPath } : {}), localPath: undefined, storageId: undefined, removedAt: at });
    }
    for (const id of stored) {
      const otherItem = (await ctx.db.query("library").withIndex("by_storage", q => q.eq("storageId", id)).collect()).some(other => other._id !== item._id);
      const otherAttachment = (await ctx.db.query("chatAttachments").withIndex("by_storage", q => q.eq("storageId", id)).collect()).some(other => !other.removedAt);
      if (!otherItem && !otherAttachment) await ctx.storage.delete(id);
    }
    await ctx.db.delete(item._id);
    return { ...(item.localPath ? { path: item.localPath } : {}), deletes: !item.localPath || ours(item.localPath) };
  },
});

export const remove = action({
  args: { key: v.string(), id: v.id("library") },
  returns: v.object({ kept: v.optional(v.string()) }),
  handler: async (ctx, args): Promise<{ kept?: string }> => {
    assertDashboardKey(args.key);
    const done: { path?: string; deletes: boolean } | null = await ctx.runMutation(internal.library.forget, { id: args.id });
    if (!done) throw new Error("It's already gone from the Library.");
    if (done.path && done.deletes) {
      // Out of the Library and every chat already; a file that cannot be deleted now (open elsewhere) is said to stay.
      try { rmSync(/*turbopackIgnore: true*/ done.path, { force: true }); } catch { return { kept: done.path }; }
    }
    return done.path && !done.deletes ? { kept: done.path } : {};
  },
});

/**
 * A chat is being deleted (dashboard.deleteChat): its files stay in the
 * Library, each pointing at another chat that still has it, or at none. A
 * stored file only this chat had is deleted with the chat, and leaves.
 */
export async function chatDeleted(ctx: MutationCtx, conversationId: Id<"conversations">) {
  for (const item of await ctx.db.query("library").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId)).collect()) {
    const others = (await attachmentsOf(ctx, item)).filter((row) => row.conversationId !== conversationId && !row.removedAt);
    const other = others[0] ? await ctx.db.get(others[0].conversationId) : null;
    if (other && !other.contactId) {
      await ctx.db.patch(item._id, {
        conversationId: other._id, messageKey: others[0].messageKey,
        projectId: other.projectId, jobId: other.jobId, taskId: other.taskId,
      });
    } else if (item.localPath || item.originPath) {
      await ctx.db.patch(item._id, { conversationId: undefined, messageKey: undefined });
    } else {
      await ctx.db.delete(item._id);
    }
  }
}

/**
 * A settled chat is being deleted for good to free space (settle.ts): the files only it had, that are Perry's to
 * delete (in his storage, or in his uploads or files folder), go with it, Library rows and all. What another chat
 * still shows, and the owner's own files elsewhere on this computer, stay in the Library as chatDeleted leaves them.
 * Returns the files on disk for the caller to delete once this commits, and the bytes freed.
 */
export async function chatPurged(ctx: MutationCtx, conversationId: Id<"conversations">): Promise<{ paths: string[]; bytes: number }> {
  const paths: string[] = [];
  let bytes = 0;
  for (const item of await ctx.db.query("library").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId)).collect()) {
    const elsewhere = (await attachmentsOf(ctx, item)).some((row) => row.conversationId !== conversationId && !row.removedAt);
    const perrys = item.localPath ? ours(item.localPath) : Boolean(item.storageId);
    if (elsewhere || !perrys) continue;
    if (item.storageId && !(await ctx.db.query("chatAttachments").withIndex("by_storage", (q) => q.eq("storageId", item.storageId)).collect()).some((row) => row.conversationId !== conversationId)
      && !(await ctx.db.query("library").withIndex("by_storage", (q) => q.eq("storageId", item.storageId)).collect()).some((other) => other._id !== item._id)) {
      await ctx.storage.delete(item.storageId);
    }
    // A file on disk counts as freed once the caller has deleted it (settle.sweep); a stored one, now.
    if (item.localPath) paths.push(item.localPath);
    else bytes += item.size;
    await ctx.db.delete(item._id);
  }
  await chatDeleted(ctx, conversationId);
  return { paths, bytes };
}

/** Whether a stored file is still shown in a chat other than this one, so deleting this chat must keep it. */
export async function storedElsewhere(ctx: QueryCtx, storageId: Id<"_storage">, conversationId: Id<"conversations">): Promise<boolean> {
  if (await byStorage(ctx, storageId)) return true;
  const rows = await ctx.db.query("chatAttachments").withIndex("by_storage", (q) => q.eq("storageId", storageId)).collect();
  return rows.some((row) => row.conversationId !== conversationId);
}
