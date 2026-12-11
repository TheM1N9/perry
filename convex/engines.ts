import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { assertDashboardKey } from "./lib/auth";
import { canInstall, ENGINE_LABELS, FREE_ENGINE, LOCKED_DOWN_BEFORE, refusal, updateOf, type EngineKind, type EngineUpdate, type LoginInteraction } from "./lib/engines";
import { defaultEngine, guestEngine } from "./installation";
import { authenticate } from "./runner";
import { queueInstall } from "./engineUpdates";
import { vEngine, vEngineStatus, vLoginInteraction } from "./schema";

/**
 * The engines on each connected computer, as the runner reports them, and
 * signing them in and out from Settings. A chat's turns go to a runner whose
 * engine for that chat is installed, signed in and not older than Perry works
 * with (codex.ts, pickRunner; the versions are in lib/engines.ts).
 *
 * Only account metadata and what the owner must do to sign in (a code, a page,
 * a command) cross this server. An engine's tokens never leave its own CLI.
 */

export type EngineStatus = Infer<typeof vEngineStatus>;
type Reported = EngineStatus & { updatedAt: number };

/** How long a runner may go unseen and still count as online. */
const ONLINE_MS = 90_000;
export const isOnline = (runner: Doc<"runners">) => !runner.revoked && (runner.lastSeenAt ?? 0) > Date.now() - ONLINE_MS;

/**
 * A runner's engines. One from before engines reported only Codex, in its
 * codex* fields, and is read from those.
 */
export function statusesOf(runner: Doc<"runners">): Reported[] {
  if (runner.engines) return runner.engines;
  if (runner.codexAvailable === undefined) return [];
  return [{
    kind: "codex",
    installed: runner.codexAvailable,
    signedIn: runner.codexAuthMode === "chatgpt",
    auth: { type: runner.codexAuthMode, label: runner.codexAuthMode === "chatgpt" ? "ChatGPT" : runner.codexAuthMode, plan: runner.codexPlanType },
    models: runner.codexModels ?? [],
    error: runner.codexError,
    updatedAt: runner.codexUpdatedAt ?? 0,
  }];
}

/** The runner can run this engine's turns now: installed and signed in. */
export const engineReady = (runner: Doc<"runners">, engine: EngineKind) =>
  statusesOf(runner).some((status) => status.kind === engine && status.installed && status.signedIn);

/** The engine's CLI on this runner is older than Perry works with, and how to update it: it is given no new turns. */
export function tooOld(runner: Doc<"runners">, engine: EngineKind): EngineUpdate | undefined {
  const status = statusesOf(runner).find((item) => item.kind === engine);
  const update = status && updateOf(status);
  return update?.need === "required" ? update : undefined;
}

/** Ready, and recent enough for Perry: a new turn may go to this runner's engine. */
export const engineUsable = (runner: Doc<"runners">, engine: EngineKind) => engineReady(runner, engine) && !tooOld(runner, engine);

/**
 * This runner's engine can be locked down for a chat with someone else (no
 * shell, files or computer: runner/engine.ts, guestLockdown), as the runner
 * says. A runner from before it said locked down only LOCKED_DOWN_BEFORE.
 */
export const engineLockable = (runner: Doc<"runners">, engine: EngineKind) =>
  statusesOf(runner).some((status) => status.kind === engine && (status.guestLockdown ?? status.kind === LOCKED_DOWN_BEFORE));

/** The same JSON whatever the order of its keys; undefined fields count as absent, as they are once stored. */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);

/**
 * Keep what the runner found. A model list that came back empty while signed
 * in (a listing that failed for a moment) keeps the one from before.
 *
 * The runner reports every half minute, and nearly always nothing has changed:
 * then nothing is written, so no change goes out to every open dashboard and
 * phone and none of them asks its queries again (pingdotgg/t3code#16775). An
 * engine's updatedAt moves only when its status does.
 */
export async function recordEngines(ctx: MutationCtx, runner: Doc<"runners">, reported: EngineStatus[]) {
  const before = statusesOf(runner);
  const now = Date.now();
  const engines = reported.map((status): Reported => ({
    ...status,
    message: status.message?.slice(0, 500),
    error: status.error?.slice(0, 500),
    latest: status.latest?.slice(0, 50),
    update: status.update?.slice(0, 300),
    models: status.models.length ? status.models : before.find((item) => item.kind === status.kind)?.models ?? [],
    updatedAt: now,
  }));
  const withoutTimes = (list: Reported[]) => canonical(list.map(({ updatedAt: _updatedAt, ...status }) => status));
  // Only stored statuses compare: a runner from before engines (codex* fields alone) is written over once.
  if (runner.engines && withoutTimes(runner.engines) === withoutTimes(engines)) return;
  const codex = engines.find((status) => status.kind === "codex");
  await ctx.db.patch(runner._id, {
    engines,
    // Runners, scripts and checks from before engines read Codex's state here.
    ...(codex ? {
      codexAvailable: codex.installed,
      codexAuthMode: codex.auth.type,
      codexPlanType: codex.auth.plan,
      codexError: codex.error,
      codexModels: codex.models.length ? codex.models : runner.codexModels,
      codexUpdatedAt: now,
    } : {}),
  });
}

// --- A chat's engine session ------------------------------------------------

export type Resume = { engine: EngineKind; cursor: string; version: number };

/**
 * Where the chat's engine session resumes, for a turn on `engine`: the chat's
 * own, or for a chat that follows the default, the default's. A chat from
 * before `resume` has its Codex thread instead. None on another engine than
 * the session's: that turn starts afresh with the chat so far.
 */
export function resumeOf(chat: Doc<"conversations">, engine: EngineKind | undefined): Resume | undefined {
  if (!engine) return undefined;
  if (chat.resume?.engine === engine) return chat.resume;
  if (engine === "codex" && chat.codexThreadId) return { engine, cursor: chat.codexThreadId, version: 1 };
  return undefined;
}

/** Fields that end a chat's engine session: its next turn starts a new one, seeded with the chat so far. */
export const FORGET_SESSION = { resume: undefined, codexThreadId: undefined } as const;

/**
 * The change to a chat for a model picked for it, which sets the chat on that
 * model's engine. Another engine than the one it was on (`current`: its own,
 * or the default it followed) starts afresh with the chat's history, and
 * hears the recalled memory again.
 */
export function pickPatch(chat: Doc<"conversations">, model: string | undefined, engine: EngineKind | undefined, current: EngineKind | undefined) {
  const switching = engine !== undefined && engine !== current;
  return {
    // Task chats inherit a model; an empty string records an intentional engine-default override.
    model: model?.trim() || (chat.taskId ? "" : undefined),
    ...(engine !== undefined && engine !== chat.engine ? { engine } : {}),
    // The owner's own move ends what Perry said about moving it (routing.moveChat).
    ...(switching ? { ...FORGET_SESSION, recallDigest: undefined, moved: undefined } : {}),
  };
}

// --- Runner side ------------------------------------------------------------

/** Each engine's status, from the runner's probes every half minute and after a sign-in. */
export const report = mutation({
  args: { token: v.string(), engines: v.array(vEngineStatus) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    await recordEngines(ctx, runner, args.engines);
    return null;
  },
});

/**
 * The owner's default engine, for the runner's quick turns (chat names, the
 * reviewer) when the chat's own engine cannot take them. Null until chosen.
 */
export const preferred = query({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<EngineKind | null> => {
    await authenticate(ctx, args.token);
    return (await defaultEngine(ctx)) ?? null;
  },
});

/** The engine the owner chose for chats with other people: one more of their own choices for the runner's quick turns. Null until chosen. */
export const guest = query({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<EngineKind | null> => {
    await authenticate(ctx, args.token);
    return (await guestEngine(ctx)) ?? null;
  },
});

/**
 * The key an engine needs from Settings → Engines, for this runner only: the
 * Gemini API key Antigravity and the Gemini CLI take. It goes into that engine's environment
 * on the computer and nowhere else.
 */
export const secret = query({
  args: { token: v.string(), name: v.literal("GEMINI_API_KEY") },
  handler: async (ctx, args): Promise<string | null> => {
    await authenticate(ctx, args.token);
    return await ctx.runQuery(internal.secrets.get, { name: args.name });
  },
});

/** Sign-ins and sign-outs the owner asked of this runner, waiting for it. */
export const queuedAuth = query({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<Array<{ engine: EngineKind; id: number; kind: "login" | "logout"; method?: string }>> => {
    const runner = await authenticate(ctx, args.token);
    return Object.entries(runner.engineAuth ?? {})
      .filter(([, request]) => request.status === "queued")
      .map(([engine, request]) => ({ engine: engine as EngineKind, id: request.id, kind: request.kind, ...(request.method ? { method: request.method } : {}) }));
  },
});

/** A runner that restarted mid sign-in cannot finish it: those are failed, to be started again. */
export const recoverAuth = mutation({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const requests = runner.engineAuth ?? {};
    if (!Object.values(requests).some((request) => request.status === "running")) return null;
    await ctx.db.patch(runner._id, {
      engineAuth: Object.fromEntries(Object.entries(requests).map(([engine, request]) => [engine, request.status === "running"
        ? { id: request.id, kind: request.kind, status: "error" as const, error: "Runner restarted. Start sign-in again." }
        : request])),
    });
    return null;
  },
});

export const claimAuth = mutation({
  args: { token: v.string(), engine: vEngine, id: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const request = runner.engineAuth?.[args.engine];
    if (request?.status !== "queued" || request.id !== args.id) return false;
    await ctx.db.patch(runner._id, { engineAuth: { ...runner.engineAuth, [args.engine]: { ...request, status: "running" } } });
    return true;
  },
});

/** How the sign-in is going: what the owner must do while it runs, then done or failed. */
export const updateAuth = mutation({
  args: {
    token: v.string(),
    engine: vEngine,
    id: v.number(),
    status: v.union(v.literal("running"), v.literal("done"), v.literal("error")),
    interaction: v.optional(vLoginInteraction),
    error: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const request = runner.engineAuth?.[args.engine];
    if (!request || request.id !== args.id || request.status !== "running") return null;
    await ctx.db.patch(runner._id, {
      engineAuth: {
        ...runner.engineAuth,
        [args.engine]: {
          id: request.id,
          kind: request.kind,
          ...(request.method ? { method: request.method } : {}),
          ...(request.code && args.status === "running" ? { code: request.code } : {}),
          status: args.status,
          ...(args.status === "running" && args.interaction ? { interaction: args.interaction } : {}),
          ...(args.error ? { error: args.error.slice(0, 500) } : {}),
        },
      },
    });
    return null;
  },
});

// --- Dashboard side ---------------------------------------------------------

export type EngineView = {
  kind: EngineKind;
  label: string;
  installed: boolean;
  version?: string;
  signedIn: boolean;
  auth: EngineStatus["auth"];
  message?: string;
  error?: string;
  /** Its CLI should be updated: it is older than Perry works with, or a newer release is out. */
  update?: EngineUpdate;
  request?: { kind: "login" | "logout"; status: "queued" | "running" | "done" | "error"; interaction?: LoginInteraction; error?: string };
  /** Its last update from Settings (engineUpdates.ts): how it is going, or how it went. */
  updating?: EngineUpdating;
  /** The ways in, for an engine with more than one: a sign-in button each. */
  methods?: Array<{ id: string; label: string }>;
  /** Perry can install it on this computer from Settings (lib/engines.ts canInstall). */
  installable?: boolean;
  /** It can be locked down for a chat with someone else: no shell, files or computer (engineLockable). */
  lockable?: true;
  /** Its desktop app is on that computer (runner/apps.ts), such as "ChatGPT" for Codex: the same account signs in. */
  app?: { name: string };
  /** It is ready with no account, as OpenCode's free models are (lib/engines.ts, FREE_ENGINE). */
  free?: true;
};

export type EngineUpdating = Pick<Doc<"engineUpdates">, "status" | "command" | "waitingFor" | "from" | "to" | "output" | "error" | "requestedAt" | "finishedAt" | "install">;

/** Each engine's last update from Settings on a computer. */
async function updatesOf(ctx: QueryCtx, runnerId: Id<"runners">): Promise<Partial<Record<EngineKind, EngineUpdating>>> {
  const latest: Partial<Record<EngineKind, EngineUpdating>> = {};
  for (const row of await ctx.db.query("engineUpdates").withIndex("by_runner_engine", (q) => q.eq("runnerId", runnerId)).collect()) {
    if ((latest[row.engine]?.requestedAt ?? 0) > row.requestedAt) continue;
    const { status, command, waitingFor, from, to, output, error, requestedAt, finishedAt, install } = row;
    latest[row.engine] = { status, command, waitingFor, from, to, output, error, requestedAt, finishedAt, ...(install ? { install } : {}) };
  }
  return latest;
}

/** Every connected computer and its engines, for Settings. */
export const list = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<Array<{ id: Doc<"runners">["_id"]; name: string; online: boolean; engines: EngineView[] }>> => {
    assertDashboardKey(args.key);
    const runners = await ctx.db.query("runners").order("desc").take(20);
    return Promise.all(runners.filter((runner) => !runner.revoked).map(async (runner) => {
      const updates = await updatesOf(ctx, runner._id);
      return {
        id: runner._id,
        name: runner.name,
        online: isOnline(runner),
        engines: statusesOf(runner).map((status) => {
          const request = runner.engineAuth?.[status.kind];
          const update = updateOf(status);
          const updating = updates[status.kind];
          return {
            ...(update ? { update } : {}),
            ...(updating ? { updating } : {}),
            kind: status.kind,
            label: ENGINE_LABELS[status.kind],
            installed: status.installed,
            version: status.version,
            signedIn: status.signedIn,
            auth: status.auth,
            message: status.message,
            error: status.error,
            ...(status.methods?.length ? { methods: status.methods } : {}),
            ...(status.app ? { app: status.app } : {}),
            ...(status.kind === FREE_ENGINE ? { free: true as const } : {}),
            ...(engineLockable(runner, status.kind) ? { lockable: true as const } : {}),
            ...(canInstall(status.kind, runner.platform as NodeJS.Platform | undefined) ? { installable: true } : {}),
            ...(request ? { request: { kind: request.kind, status: request.status, interaction: request.interaction, error: request.error } } : {}),
          };
        }),
      };
    }));
  },
});

/** Sign an engine in or out on a computer. Its runner picks this up and says what to do next. */
export const requestAuth = mutation({
  args: { key: v.string(), runnerId: v.id("runners"), engine: vEngine, kind: v.union(v.literal("login"), v.literal("logout")), method: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const runner = await ctx.db.get(args.runnerId);
    const label = ENGINE_LABELS[args.engine];
    if (!runner || !isOnline(runner)) throw new Error(`Open Perry on that computer before connecting ${label}.`);
    const status = statusesOf(runner).find((item) => item.kind === args.engine);
    // An engine too old for Perry is updated first: signing it in would lead nowhere.
    const old = tooOld(runner, args.engine);
    if (old && args.kind === "login") throw new Error(refusal(label, old, runner.name));
    if (!status?.installed) throw new Error(status?.error || status?.message || `${label} isn't installed on this computer.`);
    const current = runner.engineAuth?.[args.engine];
    if (current?.status === "queued" || current?.status === "running") throw new Error(`A ${label} sign-in is already in progress.`);
    await ctx.db.patch(runner._id, {
      engineAuth: { ...runner.engineAuth, [args.engine]: { id: (current?.id ?? 0) + 1, kind: args.kind, ...(args.method ? { method: args.method.slice(0, 40) } : {}), status: "queued" } },
    });
    return null;
  },
});

/**
 * Start an engine's sign-in on a computer if it needs one: installed, not signed in, not too old, none already
 * under way. True when one is now queued or running. The sign-in itself is the same request Settings makes
 * (requestAuth), which the runner answers with what the owner must do.
 */
export async function startSignIn(ctx: MutationCtx, runner: Doc<"runners">, engine: EngineKind): Promise<boolean> {
  const status = statusesOf(runner).find((item) => item.kind === engine);
  if (!status?.installed || status.signedIn || tooOld(runner, engine)) return false;
  const current = runner.engineAuth?.[engine];
  if (current?.status === "queued" || current?.status === "running") return true;
  await ctx.db.patch(runner._id, { engineAuth: { ...runner.engineAuth, [engine]: { id: (current?.id ?? 0) + 1, kind: "login" as const, status: "queued" as const } } });
  return true;
}

/**
 * One tap to get an engine working on a computer: install its CLI if it isn't there (into Perry's own folder,
 * no terminal and no admin rights), then sign it in, with what the owner must do shown through `list`
 * (`request.interaction`, and `updating` while it installs). Safe to call again: it does whatever is next, and
 * says which step it is on. "ready" is installed and signed in (OpenCode's free models need no account).
 */
export const setUp = mutation({
  args: { key: v.string(), runnerId: v.id("runners"), engine: vEngine },
  returns: v.union(v.literal("ready"), v.literal("installing"), v.literal("signing-in")),
  handler: async (ctx, args): Promise<"ready" | "installing" | "signing-in"> => {
    assertDashboardKey(args.key);
    const runner = await ctx.db.get(args.runnerId);
    const label = ENGINE_LABELS[args.engine];
    if (!runner || runner.revoked) throw new Error("That computer isn't connected to Perry.");
    if (!isOnline(runner)) throw new Error(`Open Perry on ${runner.name} to set up ${label}.`);
    const status = statusesOf(runner).find((item) => item.kind === args.engine);
    if (!status?.installed) return await queueInstall(ctx, runner, args.engine);
    if (status.signedIn) return "ready";
    const old = tooOld(runner, args.engine);
    if (old) throw new Error(refusal(label, old, runner.name));
    await startSignIn(ctx, runner, args.engine);
    return "signing-in";
  },
});

/**
 * Give a sign-in that waits for a code (interaction `{ type: "browser", needsCode: true }`) the code the
 * page ended on. It is kept only until the runner takes it (takeAuthCode), which passes it to the engine's
 * own CLI on that computer; Perry reads nothing of the account and keeps no token.
 */
export const submitAuthCode = mutation({
  args: { key: v.string(), runnerId: v.id("runners"), engine: vEngine, code: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const runner = await ctx.db.get(args.runnerId);
    const request = runner?.engineAuth?.[args.engine];
    const code = args.code.trim();
    if (!runner || request?.status !== "running" || request.interaction?.type !== "browser" || !request.interaction.needsCode) throw new Error("That sign-in isn't waiting for a code.");
    if (!code || code.length > 500 || /\s/.test(code)) throw new Error("That doesn't look like the code from the page. Copy it again.");
    await ctx.db.patch(runner._id, { engineAuth: { ...runner.engineAuth, [args.engine]: { ...request, code } } });
    return null;
  },
});

/** Sign-ins that have a code waiting for the runner (never the code: takeAuthCode hands that over once). */
export const authCodes = query({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<Array<{ engine: EngineKind; id: number }>> => {
    const runner = await authenticate(ctx, args.token);
    return Object.entries(runner.engineAuth ?? {})
      .filter(([, request]) => request.status === "running" && request.code)
      .map(([engine, request]) => ({ engine: engine as EngineKind, id: request.id }));
  },
});

/** The runner takes the code for a sign-in: it is returned once and cleared. */
export const takeAuthCode = mutation({
  args: { token: v.string(), engine: vEngine, id: v.number() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const request = runner.engineAuth?.[args.engine];
    if (!request?.code || request.id !== args.id || request.status !== "running") return null;
    const { code, ...rest } = request;
    await ctx.db.patch(runner._id, { engineAuth: { ...runner.engineAuth, [args.engine]: rest } });
    return code;
  },
});
