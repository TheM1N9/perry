import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { engineUsable, FORGET_SESSION, isOnline, statusesOf } from "./engines";
import { defaultEngine, engineFor } from "./installation";
import { assertDashboardKey } from "./lib/auth";
import { ENGINE_LABELS, type EngineKind } from "./lib/engines";
import { ArgumentError } from "../server/validate";

/**
 * Perry moving between the owner's computers mid-conversation ("do this on my
 * PC"): the computers it can work on, moving a chat to another one and carrying
 * on there, and pinning a background task to one (tasks.ts). Each computer is a
 * runner, connected to Perry directly or through sync (server/sync); its
 * engines, files, shell and apps are that computer's own.
 */

const PLATFORMS: Record<string, string> = { win32: "Windows", darwin: "macOS", linux: "Linux" };

export type ComputerView = {
  id: Id<"runners">;
  name: string;
  system?: string;
  online: boolean;
  /** This chat runs on it now. */
  thisChat: boolean;
  /** Engines signed in there. */
  engines: string[];
};

async function runners(ctx: QueryCtx) {
  return (await ctx.db.query("runners").collect()).filter((runner) => !runner.revoked);
}

const readyEngines = (runner: Doc<"runners">) =>
  statusesOf(runner).filter((status) => status.installed && status.signedIn).map((status) => status.kind as EngineKind);
const usableEngines = (runner: Doc<"runners">) => readyEngines(runner).filter((engine) => engineUsable(runner, engine));
const canChoose = (chat: Doc<"conversations">) => !chat.contactId && !chat.providerAgent && !chat.taskId && !chat.jobId;
const projectComputer = (project: Doc<"projects"> | null) => project?.workspace?.runnerId ?? project?.runnerId;

export const options = query({
  args: { key: v.string(), conversationId: v.optional(v.id("conversations")), projectId: v.optional(v.id("projects")) },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const chat = args.conversationId ? await ctx.db.get(args.conversationId) : null;
    if (args.conversationId && (!chat || !canChoose(chat))) return null;
    const projectId = chat?.projectId ?? args.projectId;
    const project = projectId ? await ctx.db.get(projectId) : null;
    if (projectComputer(project)) return null;
    return {
      current: chat?.codexRunnerId,
      computers: (await runners(ctx)).map((runner) => ({ id: runner._id, name: runner.name, online: isOnline(runner), engines: usableEngines(runner) }))
        .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)),
    };
  },
});

/** Set the next turn's computer before preparing it. Sessions belong to the old computer's disk. */
export async function chooseComputer(ctx: MutationCtx, chat: Doc<"conversations">, id: Id<"runners">, engine?: EngineKind, model?: string) {
  if (!canChoose(chat)) throw new ArgumentError("This chat's computer is managed by Perry.");
  const project = chat.projectId ? await ctx.db.get(chat.projectId) : null;
  const fixed = projectComputer(project);
  if (fixed && fixed !== id) throw new ArgumentError("This chat uses its project's computer.");
  const target = await ctx.db.get(id);
  if (!target || !isOnline(target)) throw new ArgumentError("This computer is offline. Choose another computer or reconnect it.");
  const engines = usableEngines(target);
  if (!engines.length) throw new ArgumentError(`No engine is ready on ${target.name}.`);
  if (chat.codexRunnerId === id && !engine) return null;
  if ((chat.pendingTurns ?? 0) > 0) throw new ArgumentError("Finish the current replies before changing computers.");
  for (const status of ["running", "queued", "error"] as const) {
    const turns = ctx.db.query("codexTurns").withIndex("by_conversation_status", q => q.eq("conversationId", chat._id).eq("status", status));
    const pending = status === "error" ? await turns.filter(q => q.and(q.eq(q.field("retrying"), true), q.eq(q.field("finalizedAt"), undefined))).first() : await turns.first();
    if (pending) throw new ArgumentError("Finish the current replies before changing computers.");
  }
  const preferred = engine ?? await engineFor(ctx, chat);
  if (!preferred) throw new ArgumentError("Choose an engine before selecting a computer.");
  // Not on that computer: the owner's default engine if it is there, else the first one it has.
  const fallback = await defaultEngine(ctx);
  const nextEngine = engines.includes(preferred) ? preferred : fallback && engines.includes(fallback) ? fallback : engines[0];
  const nextModel = model ?? (engine === undefined || engine === chat.engine ? chat.model : undefined);
  const supported = nextEngine === preferred && statusesOf(target).some(status => status.kind === nextEngine && status.models.some(item => item.id === nextModel));
  if (project && !fixed) await ctx.db.patch(project._id, { runnerId: id });
  return {
    codexRunnerId: id, engine: nextEngine, model: supported ? nextModel : undefined,
    ...(nextEngine !== preferred || nextModel && !supported ? { effort: undefined } : {}),
    ...(chat.codexRunnerId !== id ? { ...FORGET_SESSION, recallDigest: undefined, projectDigest: undefined, contextFill: undefined, contextWindow: undefined, moved: undefined } : {}),
  };
}

export const select = mutation({
  args: { key: v.string(), conversationId: v.id("conversations"), runnerId: v.id("runners") },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const chat = await ctx.db.get(args.conversationId);
    if (!chat) throw new ArgumentError("Chat not found.");
    const patch = await chooseComputer(ctx, chat, args.runnerId);
    if (patch) await ctx.db.patch(chat._id, patch);
    return null;
  },
});

export const list = internalQuery({
  args: { conversationId: v.optional(v.id("conversations")) },
  handler: async (ctx, args): Promise<ComputerView[]> => {
    const chat = args.conversationId ? await ctx.db.get(args.conversationId) : null;
    const project = chat?.projectId ? await ctx.db.get(chat.projectId) : null;
    const current = project?.workspace?.runnerId ?? project?.runnerId ?? chat?.codexRunnerId;
    return (await runners(ctx)).map((runner) => ({
      id: runner._id, name: runner.name, ...(runner.platform ? { system: PLATFORMS[runner.platform] ?? runner.platform } : {}),
      online: isOnline(runner), thisChat: runner._id === current, engines: readyEngines(runner).map((kind) => ENGINE_LABELS[kind]),
    })).sort((a, b) => Number(b.thisChat) - Number(a.thisChat) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  },
});

/** A computer by what the owner called it: its id, its name, or the start of its name or system ("my Mac", "the PC"). */
export async function resolveComputer(ctx: QueryCtx, said: string): Promise<{ runner: Doc<"runners"> } | { error: string }> {
  const all = await runners(ctx);
  const wanted = said.trim().toLowerCase().replace(/^(my|the)\s+/, "");
  const byId = all.find((runner) => runner._id === said.trim());
  if (byId) return { runner: byId };
  const exact = all.filter((runner) => runner.name.toLowerCase() === wanted);
  const partial = exact.length ? exact : all.filter((runner) => runner.name.toLowerCase().includes(wanted));
  // "PC", "Windows", "Mac", "laptop" name a computer by its system when its name does not say.
  const bySystem = partial.length ? partial : all.filter((runner) => {
    const system = (runner.platform ?? "").toLowerCase();
    return (/^(pc|windows|desktop)$/.test(wanted) && system === "win32") || (/^(mac|macbook|imac|macos)$/.test(wanted) && system === "darwin") || (/^linux$/.test(wanted) && system === "linux");
  });
  const names = all.map((runner) => `${runner.name}${runner.platform ? ` (${PLATFORMS[runner.platform] ?? runner.platform})` : ""}${isOnline(runner) ? "" : ", offline"}`).join("; ");
  if (bySystem.length === 1) return { runner: bySystem[0] };
  // Several that match: an online one if only one is.
  const online = bySystem.filter(isOnline);
  if (online.length === 1) return { runner: online[0] };
  if (!bySystem.length) return { error: `No computer called "${said}". The owner's computers: ${names || "none connected"}.` };
  return { error: `"${said}" could be ${bySystem.map((runner) => runner.name).join(" or ")}. Ask the owner which, or use its id from list_computers.` };
}

/**
 * The chat moves to another computer and goes on there: its next turn, queued
 * now behind this one, runs on that computer with the owner's request, and so do
 * the ones after, until it moves again. The engine session starts fresh there
 * (sessions live on a computer's disk); the chat's history goes with it.
 */
export const moveChat = internalMutation({
  args: { conversationId: v.id("conversations"), turnId: v.optional(v.id("codexTurns")), computer: v.string(), request: v.string() },
  handler: async (ctx, args): Promise<{ moved: boolean; computer?: string; engine?: string; note?: string; error?: string }> => {
    const chat = await ctx.db.get(args.conversationId);
    if (!chat || chat.contactId || chat.providerAgent) return { moved: false, error: "Only the owner's own chats can move between computers." };
    const found = await resolveComputer(ctx, args.computer);
    if ("error" in found) return { moved: false, error: found.error };
    const target = found.runner;
    if (!isOnline(target)) return { moved: false, error: `${target.name} is offline. Ask the owner to open Perry on it, or do it when it is back.` };
    const project = chat.projectId ? await ctx.db.get(chat.projectId) : null;
    if (project?.workspace && project.workspace.runnerId !== target._id) {
      const home = await ctx.db.get(project.workspace.runnerId);
      return { moved: false, error: `This chat's project works in a folder on ${home?.name ?? "another computer"}, so the chat stays there. For a one-off on ${target.name}, use queue_task with computer: "${target.name}".` };
    }
    const current = project?.runnerId ?? chat.codexRunnerId;
    if (current === target._id) return { moved: false, error: `This chat already runs on ${target.name}: do it here.` };
    // The chat's engine there, or the first one signed in there when it has not that one.
    const engine = await engineFor(ctx, chat);
    const ready = readyEngines(target).filter((kind) => engineUsable(target, kind));
    if (!ready.length) return { moved: false, error: `No engine is signed in on ${target.name}. Ask the owner to sign one in there (Settings → Engines).` };
    const next = engine && ready.includes(engine) ? engine : ready[0];
    await ctx.db.patch(chat._id, {
      codexRunnerId: target._id, resume: undefined, codexThreadId: undefined,
      ...(next !== engine ? { engine: next, model: undefined, effort: undefined } : {}),
    });
    if (project && !project.workspace) await ctx.db.patch(project._id, { runnerId: target._id });
    const system = target.platform ? PLATFORMS[target.platform] ?? target.platform : "its system";
    const prompt = [
      `The owner asked to carry on with this on ${target.name}, so this chat now runs there: from here on, the files, shell, apps and screen you use are ${target.name}'s (${system}), not the computer this chat was on before.`,
      `Do this on ${target.name}: ${args.request.trim()}`,
      "Say in your reply that you are on " + target.name + " now.",
    ].join("\n\n");
    const label = `↪ On ${target.name}`;
    const preparingId: Id<"codexTurns"> = await ctx.runMutation(internal.codex.prepareTurn, { conversationId: chat._id, prompt, queue: true });
    const reservation = (await ctx.db.get(preparingId))!;
    await ctx.db.patch(reservation.runId, { prompt: label });
    if (chat.channel === "web") await ctx.db.patch(chat._id, { pendingTurns: (chat.pendingTurns ?? 0) + 1 });
    await ctx.scheduler.runAfter(0, internal.brain.handleTurn, { channel: chat.channel, externalId: chat.externalId, text: prompt, preparingId, hidden: true, label, policy: "queue" });
    return {
      moved: true, computer: target.name, engine: ENGINE_LABELS[next],
      note: `Moved. End this reply now in a sentence: say you are carrying on on ${target.name}${next !== engine && engine ? ` (with ${ENGINE_LABELS[next]}, as ${ENGINE_LABELS[engine]} is not signed in there)` : ""}. The next reply runs there by itself; do not do the work here.`,
    };
  },
});

/** The computer a new background task is pinned to, checked; for queue_task. */
export const forTask = internalQuery({
  args: { computer: v.string() },
  handler: async (ctx, args): Promise<{ runnerId?: Id<"runners">; name?: string; error?: string }> => {
    const found = await resolveComputer(ctx, args.computer);
    if ("error" in found) return { error: found.error };
    if (!readyEngines(found.runner).some((kind) => engineUsable(found.runner, kind))) return { error: `No engine is signed in on ${found.runner.name}.` };
    return { runnerId: found.runner._id, name: found.runner.name };
  },
});
