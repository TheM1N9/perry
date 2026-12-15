import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { hide, savedValues } from "./vault";
import { scrub } from "./lib/secrets";
import { assertDashboardKey } from "./lib/auth";
import { desktopUI, sensitiveAction } from "./lib/desktopSensitivity";
import { runningPets } from "./todos";
import { PATHS } from "../runner/home";

/** A desktop request is valid only for this turn, device and uninterrupted period of screen access. */
// Allow the native helper its usual 30 seconds even with the longest countdown.
export const LOOK_WAIT_MS = 30_000 + 10_000;
const DEFAULT_COUNTDOWN = 3;
export const CANCELLED = "The owner cancelled this desktop action. Do not retry or attempt another way.";
export const TEACH_WAIT_MS = 120_000;
const fresh = (row: Doc<"screenLooks">) => row.createdAt > Date.now() - (row.teach ? TEACH_WAIT_MS : LOOK_WAIT_MS);
const chatArgs = { conversationId: v.id("conversations"), turnId: v.id("codexTurns") };
type Chat = { conversationId: Id<"conversations">; turnId: Id<"codexTurns">; revision?: number; action?: string };

const tookOver = "The owner took over. Some input may already have been sent. Do not retry this step. Call read_ui or screenshot to wait for Resume and check the screen before continuing.";
// Speech holds are short lived even if the browser disappears. A stale close
// cannot release another tab's utterance or a second phrase still decoding.
// Each preview refreshes its hold, so a long utterance stays held.
export const SPEECH_HOLD_MS = 60_000;
export function liveSpeech(chat: Doc<"conversations">) {
  return chat.liveSpeech?.filter(item => item.startedAt > Date.now() - SPEECH_HOLD_MS) ?? [];
}

/** Marks a Perry Live preview in the prompt. Writing instructions explain it (assistant.ts). */
export const VOICE_PREVIEW = "Perry Live preview: the owner is still speaking.";

export function previewAction(action?: string) {
  return action === "open_app" || action === "read_ui" || action === "point";
}

const reads = (action?: string) => action === "read_ui" || action === "screenshot";

async function allowed(ctx: QueryCtx, args: Chat, speech = true) {
  const install = await ctx.db.query("installation").first();
  const revision = install?.screenRevision ?? 0;
  if (!install || install.screenLook === false || install.paused || (args.revision !== undefined && revision !== args.revision)) {
    throw new Error("Desktop access is off or interrupted. Do not look or act another way.");
  }
  const chat = await ctx.db.get(args.conversationId);
  const turn = await ctx.db.get(args.turnId);
  if (!chat || chat.contactId || chat.jobId || chat.taskId || !turn || turn.ownerTasks === undefined || turn.guest || turn.conversationId !== chat._id ||
      turn.status !== "running" || turn.stopRequested || turn.stopped) throw new Error("Desktop actions require a live owner chat.");
  if (speech && args.action && liveSpeech(chat).length && !previewAction(args.action)) {
    throw new Error("The owner is still speaking. Wait for the final transcript before acting.");
  }
  if (turn.desktopTeaching && args.action && !reads(args.action) && args.action !== "point") {
    throw new Error("The owner does the clicking in teach mode. Guide them with point.");
  }
  const takeover = turn.desktopTakeover;
  return { revision, seconds: install.desktopCountdown ?? DEFAULT_COUNTDOWN, full: chat.access === "full", runId: turn.runId, generation: takeover?.generation ?? 0,
    paused: !!takeover?.paused, needsRead: !!takeover?.needsRead };
}

async function uninterrupted(ctx: QueryCtx, args: Chat & { generation?: number }) {
  // Speech withdraws an asked step by moving the generation. Report that as a
  // takeover, since input may already have been sent, before the speech hold.
  const state = await allowed(ctx, args, false);
  if ((args.generation ?? 0) !== state.generation) throw new Error(tookOver);
  return await allowed(ctx, args);
}

export const check = internalQuery({ args: { ...chatArgs, revision: v.number(), generation: v.number() }, handler: uninterrupted });

function supports(pet: Doc<"petPresence">, action: string, namedWindow: boolean) {
  if (!pet.desktop) return false;
  if (action === "point") return pet.desktop.point === true;
  return action === "screenshot" ? !namedWindow || pet.desktop.namedWindow : pet.desktop.control;
}

function clean(value: unknown, values: string[], limit = 100) {
  if (typeof value !== "string") return undefined;
  return scrub(hide(value, values)).text.replace(/\s+/g, " ").trim().slice(0, limit) || undefined;
}

/** Record the step here, including denials, independently of an engine's optional trace. */
export const begin = internalMutation({
  args: { ...chatArgs, action: v.string(), app: v.optional(v.string()), target: v.optional(v.string()), namedWindow: v.boolean() },
  handler: async (ctx, args) => {
    const { revision, runId, full, generation, paused, needsRead } = await allowed(ctx, args);
    if (needsRead && !reads(args.action)) throw new Error(tookOver);
    const previous = await ctx.db.query("screenLooks").withIndex("by_turn", q => q.eq("turnId", args.turnId)).first();
    const pets = await runningPets(ctx);
    const pet = previous ? pets.find(p => p.device === previous.device) : pets[0];
    if (!pet?.desktop) throw new Error("Start or update the desktop pet on that computer to use desktop tools.");
    if (args.action === "act" && !pet.desktop.batch) throw new Error("Update the desktop pet to use batched actions.");
    if (!supports(pet, args.action, args.namedWindow)) throw new Error(args.action === "point"
      ? "Pointing needs an updated desktop pet with owner input detection." : args.namedWindow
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
    const reading = pet.desktopUI;
    const ui = reading?.turnId === args.turnId && reading.revision === revision ? reading : undefined;
    return { span, full, ui, generation, paused, device: pet.device, presence: pet._id, name: name ?? "the paired computer", revision };
  },
});

async function authorized(ctx: QueryCtx, args: Chat & { approvalId: Id<"approvals">; action?: string; generation?: number }) {
  const { full, seconds, paused, needsRead } = await uninterrupted(ctx, args);
  if (paused || (needsRead && !reads(args.action))) throw new Error(tookOver);
  const grant = await ctx.db.get(args.approvalId);
  if (!grant?.desktop || grant.turnId !== args.turnId || grant.conversationId !== args.conversationId || grant.kind !== "tool" ||
      !(grant.status === "approved" || (full && grant.status === "auto"))) throw new Error("Desktop permission expired.");
  if (args.action === "act" && !full) throw new Error("Approve desktop steps individually after an access change.");
  return seconds;
}

export const ask = internalMutation({
  args: { ...chatArgs, device: v.optional(v.id("petDevices")), presence: v.id("petPresence"), generation: v.number(), revision: v.number(), approvalId: v.id("approvals"), action: v.string(), why: v.string(), parameters: v.string() },
  handler: async (ctx, { presence, ...args }): Promise<Id<"screenLooks">> => {
    const seconds = await authorized(ctx, args);
    const pet = (await runningPets(ctx)).find(p => p._id === presence);
    const params = JSON.parse(args.parameters);
    if (!pet || pet.device !== args.device || !supports(pet, args.action, Boolean(params.app))) throw new Error("That desktop action is no longer available.");
    if ((args.action === "act" || params.after || params.region) && !pet.desktop?.batch) throw new Error("Update the desktop pet for batches and full-resolution regions.");
    const previous = await ctx.db.query("screenLooks").withIndex("by_turn", q => q.eq("turnId", args.turnId)).first();
    if (previous && previous.device !== pet.device) throw new Error("The active computer changed. Check the screen again.");
    const pending = await ctx.db.query("screenLooks").withIndex("by_status", q => q.eq("status", "asked").gt("createdAt", Date.now() - TEACH_WAIT_MS)).collect();
    if (pending.some(row => row.device === pet.device && fresh(row))) throw new Error("Another desktop action is in progress. Wait for it to finish.");
    const teach = args.action === "point" && params.teach === true;
    if (teach) await ctx.db.patch(args.turnId, { desktopTeaching: true });
    const reading = pet.desktopUI;
    const ui = reading?.turnId === args.turnId && reading.revision === args.revision ? reading : undefined;
    if (args.action === "act" && params.steps.some((step: { action: string }) =>
      sensitiveAction(step.action, { ...step, app: params.app }, args.why, ui))) {
      throw new Error("The controls changed. Check the target with read_ui before continuing.");
    }
    const description = sensitiveAction(args.action, params, args.why, ui);
    const values = await savedValues(ctx);
    const countdown = seconds && description ? { seconds, description: clean(description, values, 200) ?? "Desktop action" } : undefined;
    // A previous segment may have just revealed this target. Tell the pet
    // the server has already applied its countdown policy to this step.
    if (description && params.after) args.parameters = JSON.stringify({ ...params, sensitive: true });
    return await ctx.db.insert("screenLooks", {
      ...args, countdown, teach, device: pet.device, why: clean(args.why, values) ?? "Desktop task",
      name: clean(params.target, values) ?? clean(params.app, values),
      which: params.app || params.which === "window" ? "window" : "screen", status: "asked", createdAt: Date.now(),
    });
  },
});

async function active(ctx: QueryCtx, row: Doc<"screenLooks">) {
  if (!row.turnId || !row.approvalId || !fresh(row)) return false;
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
    if (row?.turnId) await uninterrupted(ctx, { ...row, turnId: row.turnId });
    return row && await active(ctx, row) ? row : null;
  },
});

/** A completed segment is discarded before the next approval can wait. */
export const clearResult = internalMutation({
  args: { id },
  handler: async (ctx, { id }) => { await ctx.db.patch(id, { result: undefined }); },
});

/** The tool has consumed the response or stopped waiting. Retain no UI tree or typed text in the queue. */
export const finish = internalMutation({
  args: { id: v.optional(id), span: v.id("runSpans"), status: v.union(v.literal("ok"), v.literal("declined"), v.literal("error")) },
  handler: async (ctx, args) => {
    const row = args.id ? await ctx.db.get(args.id) : null;
    if (row) await ctx.db.patch(row._id, { parameters: undefined, result: undefined, countdown: undefined, status: row.status === "asked" ? "failed" : row.status });
    // A failed, stale or cancelled read cannot unlock a later write.
    if (args.status === "ok" && row?.status === "done" && row.turnId && reads(row.action)) {
      const state = (await ctx.db.get(row.turnId))?.desktopTakeover;
      if (state?.needsRead && !state.paused && state.generation === row.generation) {
        await ctx.db.patch(row.turnId, { desktopTakeover: { ...state, needsRead: false } });
      }
    }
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

async function pendingId(ctx: QueryCtx, args: { device?: Id<"petDevices"> }) {
  const rows = await ctx.db.query("screenLooks").withIndex("by_status", q => q.eq("status", "asked").gt("createdAt", Date.now() - TEACH_WAIT_MS)).collect();
  const row = rows.find(r => r.device === args.device && fresh(r));
  return row && await active(ctx, row) ? row._id : null;
}

export const pendingForPet = internalQuery({
  args: { device: petArgs.device },
  handler: pendingId,
});

/** Stop, pause, revocation or completion withdraw the ID and cancel the local child. */
export const pending = query({
  args: petArgs,
  handler: (ctx, args) => {
    assertDashboardKey(args.key);
    return pendingId(ctx, args);
  },
});

async function release(ctx: MutationCtx, row: Doc<"screenLooks">) {
  await ctx.db.patch(row._id, { claimed: true, parameters: undefined, countdown: undefined });
  const style = row.action === "point" ? await pointStyle(ctx) : undefined;
  const mouseSpeed = ["act", "click", "scroll"].includes(row.action ?? "") ? await speed(ctx) : undefined;
  return { ...JSON.parse(row.parameters ?? "{}"), ...(mouseSpeed && { mouseSpeed }), ...(style && { style }), action: row.action, which: row.which, turnId: row.turnId, ...(row.action === "screenshot" ? { jpeg: true } : {}) };
}

/** Only the native pet claims an action. A countdown claim gets no executable parameters. */
export const claim = mutation({
  args: { ...petArgs, id, canCountDown: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await ctx.db.get(args.id);
    if (!row || row.device !== args.device || row.claimed || row.countdown?.token || row.status !== "asked" || !await active(ctx, row)) return null;
    if (!row.countdown) return release(ctx, row);
    if (!args.canCountDown) throw new Error("Update the desktop pet to show the countdown before this action.");
    const countdown = { ...row.countdown, token: randomUUID() };
    await ctx.db.patch(row._id, { countdown });
    return { countdown };
  },
});

/** Start only once the pet shows its card. Network delay and a sleeping pet cannot spend the owner's time. */
export const countdown = mutation({
  args: { ...petArgs, id, token: v.string(), decision: v.union(v.literal("shown"), v.literal("elapsed"), v.literal("now"), v.literal("cancel")) },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await ctx.db.get(args.id);
    const card = row?.countdown;
    if (!row || row.device !== args.device || row.status !== "asked" || !card || card.token !== args.token || !await active(ctx, row)) return null;
    if (args.decision === "cancel") {
      await ctx.db.patch(row._id, { status: "failed", error: CANCELLED, parameters: undefined, countdown: undefined });
      return null;
    }
    if (args.decision === "shown") {
      if (card.shownAt !== undefined) return null;
      await ctx.db.patch(row._id, { countdown: { ...card, shownAt: Date.now() } });
      return true;
    }
    if (card.shownAt === undefined || (args.decision === "elapsed" && Date.now() < card.shownAt + card.seconds * 1000)) return null;
    return release(ctx, row);
  },
});

// Reserve before the upload. Even if the pet disappears before fulfil, the sweep
// knows the file. A paired pet cannot nominate an owner's upload for deletion.
export const reservePicture = mutation({
  // Frames are JPEG unless the pet falls back to Electron's PNG capture.
  args: { ...petArgs, id, format: v.optional(v.union(v.literal("png"), v.literal("jpg"))) },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await ctx.db.get(args.id);
    if (!row || row.device !== args.device || !row.claimed || row.action !== "screenshot" || row.status !== "asked" || row.path || !await active(ctx, row)) {
      throw new Error("This screenshot request has ended.");
    }
    const uploadId = randomUUID();
    await ctx.db.patch(row._id, { path: join(PATHS.uploads, `${uploadId}.${args.format ?? "png"}`) });
    return uploadId;
  },
});

// A claimed action anchors the pet to one turn between tool calls. The individual
// request can be finished, but its device, turn and access revision must still match.
async function controlling(ctx: QueryCtx, args: { key: string; device?: Id<"petDevices">; id: Id<"screenLooks"> }) {
  assertDashboardKey(args.key);
  const row = await ctx.db.get(args.id);
  if (!row?.claimed || !row.turnId || row.device !== args.device || reads(row.action)) return null;
  try {
    // Speech holds new input but keeps the session, its panel and the owner's Pause.
    const state = await allowed(ctx, { ...row, turnId: row.turnId }, false);
    return { ...state, turnId: row.turnId, conversationId: row.conversationId };
  } catch { return null; }
}

export const controllingTurn = query({
  args: { ...petArgs, id },
  handler: async (ctx, args) => {
    const turn = await controlling(ctx, args);
    return turn?.paused ? "paused" : !!turn;
  },
});

export const takeover = mutation({
  args: { ...petArgs, id, command: v.union(v.literal("pause"), v.literal("resume"), v.literal("stop")) },
  handler: async (ctx, args): Promise<boolean> => {
    const turn = await controlling(ctx, args);
    if (!turn) return false;
    if (args.command === "stop") {
      // Same transaction as dashboard:stopChat, guarded against stopping a successor turn.
      await ctx.runMutation(internal.codex.requestStop, { conversationId: turn.conversationId });
    } else {
      await setTakeover(ctx, turn.turnId, args.command === "pause");
    }
    return true;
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
    let result = args.result;
    let reading = row.action === "read_ui" ? args.result : undefined;
    if (row.turnId && row.revision !== undefined && !reads(row.action) && row.action !== "point") {
      // Recompute countdown hit boxes before a later step can use the diff.
      // Strip the private hint from the queue and the model response.
      const { controls, ...report } = JSON.parse(args.result);
      if (controls) {
        reading = JSON.stringify(controls);
        result = JSON.stringify(report);
      }
    }
    if (args.path) {
      if (!row.turnId || args.path !== row.path) throw new Error("This file was not reserved for this screenshot.");
      const parsed = JSON.parse(result);
      const values = await savedValues(ctx);
      const summary = [...new Set([clean(parsed?.app, values), clean(parsed?.name, values), row.name, row.why].filter(Boolean))].join(", ").slice(0, 200);
      const retention = (await ctx.db.query("installation").first())?.screenshotRetention;
      const kept = retention === "keep";
      await ctx.runMutation(internal.media.shareFromTurn, { turnId: row.turnId, path: args.path, screenshot: { id: row._id, summary, kept } });
      await ctx.db.patch(row._id, { kept: kept || undefined, expiresAt: retention === "day" ? Date.now() + 86_400_000 : undefined });
    }
    if (reading && row.turnId && row.revision !== undefined) {
      const pet = (await runningPets(ctx)).find(p => p.device === row.device);
      if (pet) await ctx.db.patch(pet._id, { desktopUI: desktopUI(reading, row.turnId, row.revision) });
    }
    await ctx.db.patch(row._id, { status: "done", result });
  },
});

async function pointStyle(ctx: QueryCtx) {
  const install = await ctx.db.query("installation").first();
  return { color: install?.pointColor ?? "#00786f", size: install?.pointSize ?? 18 };
}

export const getPointStyle = query({
  args: { key: v.string() },
  handler: (ctx, args) => { assertDashboardKey(args.key); return pointStyle(ctx); },
});

export const setPointStyle = mutation({
  args: { key: v.string(), color: v.optional(v.string()), size: v.optional(v.number()) },
  handler: async (ctx, { key, color, size }) => {
    assertDashboardKey(key);
    if (color !== undefined && !/^#[0-9a-f]{6}$/i.test(color)) throw new Error("Choose a label colour.");
    if (size !== undefined && ![14, 18, 24, 32].includes(size)) throw new Error("Choose a label size.");
    const install = await ctx.db.query("installation").first();
    if (!install) throw new Error("Finish setup first.");
    await ctx.db.patch(install._id, { ...(color && { pointColor: color }), ...(size && { pointSize: size }) });
    return null;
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

export const getCountdown = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<number> => {
    assertDashboardKey(args.key);
    return (await ctx.db.query("installation").first())?.desktopCountdown ?? DEFAULT_COUNTDOWN;
  },
});

export const setCountdown = mutation({
  args: { key: v.string(), seconds: v.number() },
  handler: async (ctx, { key, seconds }) => {
    assertDashboardKey(key);
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 10) throw new Error("Choose 0 to 10 seconds.");
    const install = await ctx.db.query("installation").first();
    if (!install) throw new Error("Run pnpm run setup first.");
    await ctx.db.patch(install._id, { desktopCountdown: seconds });
    return null;
  },
});

async function setTakeover(ctx: MutationCtx, id: Id<"codexTurns">, paused: boolean) {
  const state = (await ctx.db.get(id))?.desktopTakeover;
  if (paused !== !!state?.paused) await ctx.db.patch(id, {
    desktopTakeover: { generation: (state?.generation ?? 0) + (paused ? 1 : 0), paused, needsRead: true },
  });
}

const voiceArgs = { key: v.string(), chat: v.id("conversations") };
function running(ctx: QueryCtx, chat: Id<"conversations">) {
  return ctx.db.query("codexTurns").withIndex("by_conversation_status", q => q.eq("conversationId", chat).eq("status", "running")).first();
}

export const voiceState = query({
  args: { key: v.string(), chat: v.optional(v.id("conversations")) },
  handler: async (ctx, { key, chat }) => {
    assertDashboardKey(key);
    const install = await ctx.db.query("installation").first();
    const turn = chat && await running(ctx, chat);
    return {
      available: !!install && !install.paused && install.screenLook !== false && !!(await runningPets(ctx))[0]?.desktop?.control,
      /** Stop, wait and go on are commands only while a turn runs in this chat. */
      running: !!turn || !!(chat && await ctx.db.query("codexTurns").withIndex("by_conversation_status", q => q.eq("conversationId", chat).eq("status", "queued")).first()),
      paused: turn?.desktopTakeover?.paused ? turn._id : undefined,
    };
  },
});

export const voice = mutation({
  args: { ...voiceArgs, id: v.string(), command: v.union(v.literal("start"), v.literal("finish"), v.literal("pause"), v.literal("resume")) },
  handler: async (ctx, { key, chat, id, command }) => {
    assertDashboardKey(key);
    const owner = await ctx.db.get(chat);
    if (!owner || owner.channel !== "web" || owner.contactId || owner.jobId || owner.taskId || !id || id.length > 128) throw new Error("Voice control requires your own chat.");
    const turn = await running(ctx, chat);
    if (command === "resume") {
      if (turn?._id === id) await setTakeover(ctx, turn._id, false);
      return;
    }
    const current = liveSpeech(owner);
    const remaining = current.filter(item => item.id !== id);
    if (command === "start") {
      if (remaining.length >= 8) throw new Error("Too many speech requests. Wait for transcription.");
      remaining.push({ id, startedAt: Date.now() });
      // Invalidate even a grant waiting for approval. Finishing speech must
      // never resurrect a withdrawn click, countdown or partially run batch.
      // A second phrase keeps an app opening for the first one.
      if (!current.length && turn && !turn.desktopTakeover?.paused) {
        await ctx.db.patch(turn._id, { desktopTakeover: {
          generation: (turn.desktopTakeover?.generation ?? 0) + 1, paused: false, needsRead: !!turn.desktopTakeover?.needsRead,
        } });
      }
    } else if (command === "finish" && remaining.length === current.length) return;
    // A spoken stop pauses even after its hold expired or was released.
    if (command === "pause") {
      if (turn) await setTakeover(ctx, turn._id, true);
      // An early app request may still be in preparation when “stop” arrives.
      for (const queued of await ctx.db.query("codexTurns").withIndex("by_conversation_status", q => q.eq("conversationId", chat).eq("status", "queued")).collect()) {
        if (queued.voicePreview === id) await setTakeover(ctx, queued._id, true);
      }
    }
    await ctx.db.patch(chat, { liveSpeech: remaining.length ? remaining : undefined });
  },
});

async function speed(ctx: QueryCtx) {
  return (await ctx.db.query("installation").first())?.mouseSpeed ?? "instant";
}
export const getMouseSpeed = query({
  args: { key: v.string() },
  handler: (ctx, { key }) => { assertDashboardKey(key); return speed(ctx); },
});
export const setMouseSpeed = mutation({
  args: { key: v.string(), speed: v.union(v.literal("slow"), v.literal("normal"), v.literal("instant")) },
  handler: async (ctx, { key, speed }) => {
    assertDashboardKey(key);
    const install = await ctx.db.query("installation").first();
    if (!install) throw new Error("Finish setup first.");
    await ctx.db.patch(install._id, { mouseSpeed: speed });
  },
});
