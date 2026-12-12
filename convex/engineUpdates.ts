import { v, type Infer } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { isOnline, startSignIn, statusesOf } from "./engines";
import { assertDashboardKey } from "./lib/auth";
import { canInstall, CLI_SOURCES, ENGINE_LABELS, updateOf, type CliSource, type EngineKind } from "./lib/engines";
import { authenticate } from "./runner";
import { vEngine, vEngineUpdateStatus } from "./schema";
import { ArgumentError } from "../server/validate";

/**
 * Updating an engine's CLI from Settings, on the computer it is on. The owner
 * asks here; that computer's runner picks the request up, the way it does a
 * sign-in, and runs the command that fits how the CLI was installed there
 * (runner/versions.ts, updatePlan). It never runs one while a reply is
 * running on that engine there, and starts none on it until it is done; one
 * that would need admin rights is not run at all, and the owner is shown the
 * command instead. Afterwards the runner looks at the engine again, so a CLI
 * that was too old for Perry takes replies again at once.
 *
 * The runner works the command out itself, from where the CLI is on that
 * computer. The one kept here is only for Settings to show: nothing written
 * to this table is ever run.
 *
 * Antigravity has none: Perry downloads the one version it pins, and a newer
 * one comes with an update to Perry itself.
 *
 * An engine that isn't on a computer at all is installed the same way
 * (install, below): a row marked `install`, which the runner fills from the
 * CLI's source (npm, the ACP registry or its maker's installer script) into
 * Perry's own folder for it.
 */

type EngineUpdateStatus = Infer<typeof vEngineUpdateStatus>;

/** Still to finish: while one is, no other is asked for on that engine there. */
const OPEN: EngineUpdateStatus[] = ["queued", "waiting", "running"];
/** What the runner sends of what the command printed: its end, which says how it went. */
const OUTPUT_MAX = 6_000;

const rowsOf = (ctx: QueryCtx, runnerId: Id<"runners">, engine?: EngineKind) => ctx.db.query("engineUpdates")
  .withIndex("by_runner_engine", (q) => engine ? q.eq("runnerId", runnerId).eq("engine", engine) : q.eq("runnerId", runnerId))
  .collect();

// --- Dashboard side ---------------------------------------------------------

/** Update an engine's CLI on a computer. Its runner picks this up; Settings shows how it goes. */
export const request = mutation({
  args: { key: v.string(), runnerId: v.id("runners"), engine: vEngine },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const runner = await ctx.db.get(args.runnerId);
    const label = ENGINE_LABELS[args.engine];
    if (!runner || runner.revoked) throw new ArgumentError("That computer isn't connected to Perry.");
    if (!CLI_SOURCES[args.engine]) throw new ArgumentError(`${label} comes with Perry, which downloads the version it works with. A newer one comes with an update to Perry.`);
    if (!isOnline(runner)) throw new ArgumentError(`Open Perry on ${runner.name} to update ${label} there.`);
    const status = statusesOf(runner).find((item) => item.kind === args.engine);
    if (!status?.installed && !status?.version) throw new ArgumentError(`${label} isn't installed on ${runner.name}.`);
    const update = updateOf(status);
    if (!update) throw new ArgumentError(`${label} on ${runner.name} is up to date.`);
    const rows = await rowsOf(ctx, runner._id, args.engine);
    if (rows.some((row) => OPEN.includes(row.status))) throw new ArgumentError(`${label} is already being updated on ${runner.name}.`);
    for (const row of rows) await ctx.db.delete(row._id);
    await ctx.db.insert("engineUpdates", {
      runnerId: runner._id, engine: args.engine, status: "queued", command: update.command, from: update.version, requestedAt: Date.now(),
    });
    return null;
  },
});

/**
 * Install an engine's CLI on a computer where it isn't, from Settings or the dashboard's first page: its runner
 * puts the CLI from its source (npm, the ACP registry or its maker's installer) in a folder of Perry's own
 * (runner/versions.ts, installPlan), as T3 Code manages its Codex,
 * so nobody opens a terminal and nothing needs admin rights. Settings shows how it goes, as for an update.
 */
export const install = mutation({
  args: { key: v.string(), runnerId: v.id("runners"), engine: vEngine },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const runner = await ctx.db.get(args.runnerId);
    const label = ENGINE_LABELS[args.engine];
    const source = CLI_SOURCES[args.engine];
    if (!runner || runner.revoked) throw new ArgumentError("That computer isn't connected to Perry.");
    if (!source) throw new ArgumentError(`${label} can't be installed from Perry.`);
    if (!canInstall(args.engine, runner.platform as NodeJS.Platform | undefined)) throw new ArgumentError(`${label} isn't made for ${runner.name}'s system.`);
    if (!isOnline(runner)) throw new ArgumentError(`Open Perry on ${runner.name} to install ${label} there.`);
    if (statusesOf(runner).find((item) => item.kind === args.engine)?.installed) throw new ArgumentError(`${label} is already installed on ${runner.name}.`);
    const rows = await rowsOf(ctx, runner._id, args.engine);
    if (rows.some((row) => OPEN.includes(row.status))) throw new ArgumentError(`${label} is already being installed on ${runner.name}.`);
    for (const row of rows) await ctx.db.delete(row._id);
    await ctx.db.insert("engineUpdates", { runnerId: runner._id, engine: args.engine, status: "queued", install: true, command: shownInstall(source), requestedAt: Date.now() });
    return null;
  },
});

/**
 * Install an engine's CLI, for the dashboard's one-tap set up (engines.setUp): as `install`, and once it is
 * installed its sign-in is started (progress, below). One already being installed is marked the same.
 */
export async function queueInstall(ctx: MutationCtx, runner: Doc<"runners">, engine: EngineKind): Promise<"installing"> {
  const source = CLI_SOURCES[engine];
  const label = ENGINE_LABELS[engine];
  if (!source) throw new ArgumentError(`${label} can't be installed from Perry.`);
  if (!canInstall(engine, runner.platform as NodeJS.Platform | undefined)) throw new ArgumentError(`${label} isn't made for ${runner.name}'s system.`);
  const rows = await rowsOf(ctx, runner._id, engine);
  const open = rows.find((row) => OPEN.includes(row.status) && row.install);
  if (open) { if (!open.signIn) await ctx.db.patch(open._id, { signIn: true }); return "installing"; }
  if (rows.some((row) => OPEN.includes(row.status))) throw new ArgumentError(`${label} is being updated on ${runner.name}.`);
  for (const row of rows) await ctx.db.delete(row._id);
  await ctx.db.insert("engineUpdates", { runnerId: runner._id, engine, status: "queued", install: true, signIn: true, command: shownInstall(source), requestedAt: Date.now() });
  return "installing";
}

/** What Settings shows for an install until the runner says the exact command it runs. Nothing here is ever run. */
function shownInstall(source: CliSource): string {
  if (source.type === "npm") return `npm install ${[source.package, ...source.with ?? []].join(" ")}`;
  if (source.type === "registry") return `download ${source.id} from the ACP registry`;
  return `curl -fsSL ${source.url} | bash`;
}

// --- Runner side ------------------------------------------------------------

/** Updates the owner asked of this runner, waiting for it. */
export const queued = query({
  args: { token: v.string() },
  handler: async (ctx, args): Promise<Array<{ id: Id<"engineUpdates">; engine: EngineKind; install?: boolean }>> => {
    const runner = await authenticate(ctx, args.token);
    return (await rowsOf(ctx, runner._id)).filter((row) => row.status === "queued").map((row) => ({ id: row._id, engine: row.engine, ...(row.install ? { install: true } : {}) }));
  },
});

/**
 * A runner that restarted mid update cannot say how it went: that one failed,
 * to be looked at and tried again. One that was still waiting is taken up again.
 */
export const recover = mutation({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    for (const row of await rowsOf(ctx, runner._id)) {
      if (row.status === "waiting") await ctx.db.patch(row._id, { status: "queued", waitingFor: undefined });
      if (row.status === "running") {
        await ctx.db.patch(row._id, {
          status: "error", finishedAt: Date.now(),
          error: `Perry restarted on this computer during the update. If ${ENGINE_LABELS[row.engine]} is still old, try again.`,
        });
      }
    }
    return null;
  },
});

/** Take an update on: from now, this runner starts no new reply on that engine until it is done. */
export const claim = mutation({
  args: { token: v.string(), id: v.id("engineUpdates") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const row = await ctx.db.get(args.id);
    if (!row || row.runnerId !== runner._id || row.status !== "queued") return false;
    await ctx.db.patch(row._id, { status: "waiting" });
    return true;
  },
});

/** How the update is going: waiting for replies, running with what it printed so far, then how it ended. */
export const progress = mutation({
  args: {
    token: v.string(),
    id: v.id("engineUpdates"),
    status: v.union(v.literal("waiting"), v.literal("running"), v.literal("done"), v.literal("error"), v.literal("elevate")),
    waitingFor: v.optional(v.string()),
    command: v.optional(v.string()),
    output: v.optional(v.string()),
    to: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runner = await authenticate(ctx, args.token);
    const row = await ctx.db.get(args.id);
    if (!row || row.runnerId !== runner._id || !OPEN.includes(row.status) || row.status === "queued") return null;
    const finished = !OPEN.includes(args.status);
    await ctx.db.patch(row._id, {
      status: args.status,
      waitingFor: args.status === "waiting" ? args.waitingFor?.slice(0, 200) : undefined,
      ...(args.command ? { command: args.command.slice(0, 300) } : {}),
      ...(args.output !== undefined ? { output: args.output.slice(-OUTPUT_MAX) } : {}),
      ...(args.to ? { to: args.to.slice(0, 50) } : {}),
      ...(args.error ? { error: args.error.slice(0, 500) } : {}),
      ...(args.status === "running" && !row.startedAt ? { startedAt: Date.now() } : {}),
      ...(finished ? { finishedAt: Date.now() } : {}),
    });
    // A one-tap set up goes on to sign in: the runner reported the installed engine before it said done.
    if (args.status === "done" && row.install && row.signIn) await startSignIn(ctx, runner, row.engine);
    return null;
  },
});
