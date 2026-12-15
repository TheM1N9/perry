import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { internal } from "./_generated/api";
import { hide, savedValues } from "./vault";
import { scrub } from "./lib/secrets";
import { assertDashboardKey } from "./lib/auth";
import { runningPets } from "./todos";
import { PATHS } from "../runner/home";

/** A desktop request is valid only for this turn, device and uninterrupted period of screen access. */
export const LOOK_WAIT_MS = 30_000;
const chatArgs = { conversationId: v.id("conversations"), turnId: v.id("codexTurns") };
type Chat = { conversationId: Id<"conversations">; turnId: Id<"codexTurns">; revision?: number };

async function allowed(ctx: QueryCtx, args: Chat) {
  const install = await ctx.db.query("installation").first();
  const revision = install?.screenRevision ?? 0;
  if (!install || install.screenLook === false || install.paused || (args.revision !== undefined && revision !== args.revision)) {
    throw new Error("Desktop access is off or interrupted. Do not look or act another way.");
  }
  const chat = await ctx.db.get(args.conversationId);
  const turn = await ctx.db.get(args.turnId);
  if (!chat || chat.contactId || chat.jobId || chat.taskId || !turn || turn.ownerTasks === undefined || turn.guest || turn.conversationId !== chat._id ||
      turn.status !== "running" || turn.stopRequested || turn.stopped) throw new Error("Desktop actions require a live owner chat.");
  return { revision, full: chat.access === "full", runId: turn.runId };
}

export const check = internalQuery({ args: { ...chatArgs, revision: v.number() }, handler: allowed });

function supports(pet: Doc<"petPresence">, action: string, namedWindow: boolean) {
  if (!pet.desktop) return false;
  return action === "screenshot" ? !namedWindow || pet.desktop.namedWindow : pet.desktop.control;
}

function clean(value: unknown, values: string[]) {
  if (typeof value !== "string") return undefined;
  return scrub(hide(value, values)).text.replace(/\s+/g, " ").trim().slice(0, 100) || undefined;
}

/** Record the step here, including denials, independently of an engine's optional trace. */
export const begin = internalMutation({
  args: { ...chatArgs, action: v.string(), app: v.optional(v.string()), target: v.optional(v.string()), namedWindow: v.boolean() },
  handler: async (ctx, args) => {
    const { revision, runId } = await allowed(ctx, args);
    const previous = await ctx.db.query("screenLooks").withIndex("by_turn", q => q.eq("turnId", args.turnId)).first();
    const pets = await runningPets(ctx);
    const pet = previous ? pets.find(p => p.device === previous.device) : pets[0];
    if (!pet?.desktop) throw new Error("Start or update the desktop pet on that computer to use desktop tools.");
    if (!supports(pet, args.action, args.namedWindow)) throw new Error(args.namedWindow
      ? "This computer can capture the front window only. Ask the owner to bring it to the front."
      : "Desktop control is turned off on that computer. Only screenshots are available.");
    const run = await ctx.db.get(runId);
    if (run?.status !== "running") throw new Error("This run has ended.");
    const values = await savedValues(ctx);
    const app = clean(args.app, values);
    const span = await ctx.db.insert("runSpans", {
      desktop: { app, target: clean(args.target, values) ?? (args.namedWindow ? "Window" : app ?? "Screen") },
      runId, kind: "mcpToolCall", name: args.action, callId: "desktop:" + randomUUID(), status: "running", startedAt: Date.now(),
    });
    await ctx.db.patch(runId, { toolCalls: [...(run.toolCalls ?? []), args.action] });
    const name = pet.device ? (await ctx.db.get(pet.device))?.name : "this computer";
    return { span, device: pet.device, presence: pet._id, name: name ?? "the paired computer", revision };
  },
});

async function authorized(ctx: QueryCtx, args: Chat & { approvalId: Id<"approvals"> }) {
  const { full } = await allowed(ctx, args);
  const grant = await ctx.db.get(args.approvalId);
  if (!grant?.desktop || grant.turnId !== args.turnId || grant.conversationId !== args.conversationId || grant.kind !== "tool" ||
      !(grant.status === "approved" || (full && grant.status === "auto"))) throw new Error("Desktop permission expired.");
}

export const ask = internalMutation({
  args: { ...chatArgs, device: v.optional(v.id("petDevices")), presence: v.id("petPresence"), revision: v.number(), approvalId: v.id("approvals"), action: v.string(), why: v.string(), parameters: v.string() },
  handler: async (ctx, { presence, ...args }): Promise<Id<"screenLooks">> => {
    await authorized(ctx, args);
    const pet = (await runningPets(ctx)).find(p => p._id === presence);
    const params = JSON.parse(args.parameters);
    if (!pet || pet.device !== args.device || !supports(pet, args.action, Boolean(params.app))) throw new Error("That desktop action is no longer available.");
    const previous = await ctx.db.query("screenLooks").withIndex("by_turn", q => q.eq("turnId", args.turnId)).first();
    if (previous && previous.device !== pet.device) throw new Error("The active computer changed. Check the screen again.");
    const pending = await ctx.db.query("screenLooks").withIndex("by_status", q => q.eq("status", "asked").gt("createdAt", Date.now() - LOOK_WAIT_MS)).collect();
    if (pending.some(row => row.device === pet.device)) throw new Error("Another desktop action is in progress. Wait for it to finish.");
    const values = await savedValues(ctx);
    return await ctx.db.insert("screenLooks", { ...args, why: clean(args.why, values) ?? "Desktop task",
      name: clean(params.target, values) ?? clean(params.app, values), device: pet.device, which: params.app || params.which === "window" ? "window" : "screen", status: "asked", createdAt: Date.now() });
  },
});

async function active(ctx: QueryCtx, row: Doc<"screenLooks">) {
  if (!row.turnId || !row.approvalId || row.createdAt <= Date.now() - LOOK_WAIT_MS) return false;
  try {
    await authorized(ctx, { ...row, turnId: row.turnId, approvalId: row.approvalId });
    return true;
  } catch { return false; }
}

const id = v.id("screenLooks");
const petArgs = { key: v.string(), device: v.optional(v.id("petDevices")) };

export const get = internalQuery({
  args: { id },
  handler: async (ctx, args): Promise<Doc<"screenLooks"> | null> => {
    const row = await ctx.db.get(args.id);
    return row && await active(ctx, row) ? row : null;
  },
});

/** The tool has consumed the response or stopped waiting. Retain no UI tree or typed text in the queue. */
export const finish = internalMutation({
  args: { id: v.optional(id), span: v.id("runSpans"), status: v.union(v.literal("ok"), v.literal("declined"), v.literal("error")) },
  handler: async (ctx, args) => {
    const row = args.id ? await ctx.db.get(args.id) : null;
    if (row) await ctx.db.patch(row._id, { parameters: undefined, result: undefined, status: row.status === "asked" ? "failed" : row.status });
    const span = await ctx.db.get(args.span);
    if (span?.status === "running") {
      const endedAt = Date.now();
      const result = JSON.parse(row?.result ?? "{}");
      const values = await savedValues(ctx);
      const app = span.desktop?.app ?? clean(result?.app, values);
      const target = row?.name ?? clean(result?.name, values) ?? span.desktop?.target;
      await ctx.db.patch(span._id, { status: args.status, endedAt, durationMs: endedAt - span.startedAt,
        ...(target ? { desktop: { app, target } } : {}) });
    }
  },
});

/** Old pets must never interpret a new input request as a screenshot. */
export const asked = query({
  args: petArgs,
  handler: (_ctx, args) => { assertDashboardKey(args.key); return []; },
});

/** A live subscription. Stop, pause, revocation or completion removes the ID and cancels the local child. */
export const pending = query({
  args: petArgs,
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const rows = await ctx.db.query("screenLooks").withIndex("by_status", q => q.eq("status", "asked").gt("createdAt", Date.now() - LOOK_WAIT_MS)).collect();
    const row = rows.find(r => r.device === args.device);
    return row && await active(ctx, row) ? row._id : null;
  },
});

/** Only the native pet claims an action. No replay on reload, reconnect or a second renderer. */
export const claim = mutation({
  args: { ...petArgs, id },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await ctx.db.get(args.id);
    if (!row || row.device !== args.device || row.claimed || row.status !== "asked" || !await active(ctx, row)) return null;
    await ctx.db.patch(row._id, { claimed: true, parameters: undefined });
    return { ...JSON.parse(row.parameters ?? "{}"), action: row.action, which: row.which };
  },
});

// Reserve before the upload. Even if the pet disappears before fulfil, the sweep
// knows the file. A paired pet cannot nominate an owner's upload for deletion.
export const reservePicture = mutation({
  args: { ...petArgs, id },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await ctx.db.get(args.id);
    if (!row || row.device !== args.device || !row.claimed || row.action !== "screenshot" || row.status !== "asked" || row.path || !await active(ctx, row)) {
      throw new Error("This screenshot request has ended.");
    }
    const uploadId = randomUUID();
    await ctx.db.patch(row._id, { path: join(PATHS.uploads, uploadId + ".png") });
    return uploadId;
  },
});

export const fulfil = mutation({
  args: { ...petArgs, id, path: v.optional(v.string()), result: v.optional(v.string()), error: v.optional(v.string()) },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await ctx.db.get(args.id);
    if (!row || row.device !== args.device || row.status !== "asked" || !await active(ctx, row)) return;
    if (args.error) {
      await ctx.db.patch(row._id, { status: "failed", error: args.error.slice(0, 500) });
      return;
    }
    if (!row.claimed || !args.result || args.result.length > 100_000 || (row.action === "screenshot") !== Boolean(args.path)) throw new Error("Invalid desktop result.");
    const result = JSON.parse(args.result);
    if (args.path) {
      if (!row.turnId || args.path !== row.path) throw new Error("This file was not reserved for this screenshot.");
      const values = await savedValues(ctx);
      const summary = [...new Set([clean(result?.app, values), clean(result?.name, values), row.name, row.why].filter(Boolean))].join(", ").slice(0, 200);
      const retention = (await ctx.db.query("installation").first())?.screenshotRetention;
      const kept = retention === "keep";
      await ctx.runMutation(internal.media.shareFromTurn, { turnId: row.turnId, path: args.path, screenshot: { id: row._id, summary, kept } });
      await ctx.db.patch(row._id, { kept: kept || undefined, expiresAt: retention === "day" ? Date.now() + 86_400_000 : undefined });
    }
    await ctx.db.patch(row._id, { status: "done", result: args.result });
  },
});

export const getSetting = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<boolean> => {
    assertDashboardKey(args.key);
    return (await ctx.db.query("installation").first())?.screenLook !== false;
  },
});

export const setSetting = mutation({
  args: { key: v.string(), enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    if (!install) throw new Error("Run pnpm run setup first.");
    if (install.screenLook !== args.enabled) await ctx.db.patch(install._id, { screenLook: args.enabled, screenRevision: (install.screenRevision ?? 0) + 1 });
    return null;
  },
});
