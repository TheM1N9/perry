import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { v } from "convex/values";
import { ArgumentError } from "../server/validate";
import { PATHS } from "../runner/home";
import { dashboardVersion } from "../lib/dashboard-version";
import { updateProblem } from "../lib/update-text";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { APPROVAL_TTL_MS } from "./approvals";
import { ownerClock, timezoneOf } from "./jobs";
import { assertDashboardKey } from "./lib/auth";
import { standing, type UpdateRequest, type UpdateResult } from "./lib/checkout";
import { vUpdateBy } from "./schema";

/**
 * Perry keeping himself up to date. About once a day, and once soon after he
 * starts, he checks his checkout against the branch it follows
 * (lib/checkout.ts); an update found shows on the dashboard and the pet, one
 * click from being done. At night (NIGHT_HOUR, the owner's time) he does it
 * himself, when the owner has not turned that off and nothing is going on:
 * no reply being written or waiting to be, no approval unanswered.
 *
 * This server only decides. Updating stops it (the dashboard is rebuilt), and
 * whatever it started would be stopped with it, so the update is handed to
 * `perry run`, the process that runs this server and the runner and is
 * outside both: it finds update-request.json in Perry's folder, updates the
 * checkout, and starts them again, leaving update-result.json for the next
 * tick here to read (scripts/perry.ts, selfUpdate). Without `perry run`
 * (`pnpm dev`, a server started by hand) nothing would pick a request up, so
 * none is made, and the dashboard says why.
 */

/** The hour, on the owner's clock, Perry updates himself in. */
const NIGHT_HOUR = 4;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** `perry run` looks for a request every couple of seconds; one still there after this was never picked up. */
const PICKUP_MS = 90_000;
/** A request picked up this long ago that never said how it ended was cut off partway. */
const LOST_MS = 30 * 60_000;
const DOWNLOAD_MS = 2 * 60_000;
/** The dashboard's server runs in the checkout: `perry run` starts it there. */
const REPO = process.cwd();

/** Whether this server runs under `perry run`, which does updates; it says so, with its PID, to the server it starts. */
export function supervised(): boolean {
  const pid = Number(process.env.PERRY_SUPERVISOR);
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const available = (row: Doc<"updates"> | null) => Boolean(row?.behind && !row.problem);

/** What Perry is in the middle of, if anything: an update would cut it off. */
async function busyWith(ctx: QueryCtx): Promise<string | undefined> {
  for (const runner of await ctx.db.query("runners").collect()) {
    for (const status of ["queued", "running"] as const) {
      if (await ctx.db.query("codexTurns").withIndex("by_runner_status", (q) => q.eq("runnerId", runner._id).eq("status", status)).first()) return "a reply";
    }
  }
  // A web message not queued yet; the recovery sweep releases one that is stuck.
  if (await ctx.db.query("conversations").filter((q) => q.gt(q.field("pendingTurns"), 0)).first()) return "a reply";
  if ((await ctx.db.query("conversations").collect()).some((chat) => chat.providerAgent?.status === "running" && Date.now() - (chat.providerAgent.updatedAt ?? chat.providerAgent.startedAt) < HOUR_MS)) return "an agent";
  const recent = await ctx.db.query("runs").withIndex("by_started", (q) => q.gt("startedAt", Date.now() - HOUR_MS)).collect();
  if (recent.some((run) => run.status === "running")) return "a reply";
  for (const status of ["pending", "reviewing"] as const) {
    if (await ctx.db.query("approvals").withIndex("by_status", (q) => q.eq("status", status).gt("createdAt", Date.now() - APPROVAL_TTL_MS)).first()) return "an approval";
  }
  const pet = await ctx.db.query("petSetup").first();
  if (pet?.state === "working" && Date.now() - pet.startedAt < HOUR_MS) return "setting up the desktop pet";
  // An update restarts the pet too, and a call in progress would lose the rest of its words.
  if (await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "listening")).first()) return "listening to a call";
  // And someone mid-sentence would lose what they said.
  if ((await ctx.db.query("petPresence").collect()).some((pet) => (pet.talkingUntil ?? 0) > Date.now())) return "listening to you";
  return undefined;
}

/**
 * How many chats and jobs would be cut off if Perry quit now, and whether a meeting's recording, or the owner talking to
 * the pet, would, for the desktop app to ask first. Fewer than busyWith counts: what is only queued, or waits for a limit
 * to reset, goes on when Perry is opened again.
 */
export const working = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<{ chats: number; meeting: boolean; talking: boolean }> => {
    assertDashboardKey(args.key);
    const chats = new Set<string>();
    for (const runner of await ctx.db.query("runners").collect()) {
      for (const turn of await ctx.db.query("codexTurns").withIndex("by_runner_status", (q) => q.eq("runnerId", runner._id).eq("status", "running")).collect()) chats.add(turn.conversationId);
    }
    for (const chat of await ctx.db.query("conversations").collect()) {
      if (chat.providerAgent?.status === "running" && Date.now() - (chat.providerAgent.updatedAt ?? chat.providerAgent.startedAt) < HOUR_MS) chats.add(chat._id);
    }
    return {
      chats: chats.size,
      meeting: await ctx.db.query("meetings").withIndex("by_status", (q) => q.eq("status", "listening")).first() !== null,
      talking: (await ctx.db.query("petPresence").collect()).some((pet) => (pet.talkingUntil ?? 0) > Date.now()),
    };
  },
});

/** The hour and the day on the owner's clock. */
function ownerTime(timezone: string, at = Date.now()): { hour: number; day: string } {
  try {
    return { hour: Number(ownerClock(timezone, at).slice(0, 2)), day: new Date(at).toLocaleDateString("en-CA", { timeZone: timezone }) };
  } catch {
    return ownerTime("UTC", at);
  }
}

export type UpdateView = {
  /** Identity compiled into this server, independent of remote commits or update state. */
  uiVersion?: string | null;
  /** Updates can run: Perry runs under `perry run` (perry start), which does them. */
  supervised: boolean;
  checkedAt?: number;
  /** How many changes there are to update to, and the newest; none while `problem` says why not. */
  behind: number;
  latest?: { sha: string; title: string };
  problem?: string;
  /** He updates himself at night. */
  auto: boolean;
  /** Download progress, a staged update, and installation status. */
  state: "idle" | "downloading" | "ready" | "waiting" | "updating";
  downloaded?: { sha: string; at: number };
  busy?: string;
  last?: NonNullable<Doc<"updates">["last"]>;
};

export const status = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<UpdateView> => {
    assertDashboardKey(args.key);
    const row = await ctx.db.query("updates").first();
    const install = await ctx.db.query("installation").first();
    const state = row?.requested ? "updating" : row?.wantedAt ? "waiting" : row?.downloading ? "downloading"
      : row?.downloaded && row.downloaded.sha === row.latest?.sha && available(row) ? "ready" : "idle";
    return {
      uiVersion: dashboardVersion(),
      supervised: supervised(),
      checkedAt: row?.checkedAt,
      behind: row?.behind ?? 0,
      latest: row?.latest,
      problem: row?.problem,
      auto: install?.autoUpdate !== false,
      state,
      downloaded: row?.downloaded,
      busy: state === "waiting" ? await busyWith(ctx) : undefined,
      last: row?.last,
    };
  },
});

/** Ask for the update to be installed: now, or as soon as Perry isn't busy. */
async function requestInstall(ctx: MutationCtx, expectedSha?: string): Promise<{ waitingFor?: string }> {
  if (!supervised()) throw new ArgumentError("Open the Perry app on Perry's computer and choose Update Perry in its menu.");
  const row = await ctx.db.query("updates").first();
  if (!row || !available(row)) throw new ArgumentError(row?.problem ?? "There's nothing new to update to.");
  if (row.downloading) throw new ArgumentError("Wait for the download to finish.");
  if (expectedSha && (row.downloaded?.sha !== expectedSha || row.latest?.sha !== expectedSha)) throw new ArgumentError("The available update changed. Download it again.");
  if (!row.requested && !row.wantedAt) await ctx.db.patch(row._id, { wantedAt: Date.now(), wantedTarget: expectedSha });
  await ctx.scheduler.runAfter(0, internal.updates.tick, {});
  return { waitingFor: await busyWith(ctx) };
}

/** Update now, from the dashboard or the pet; if Perry is busy, as soon as he isn't. */
export const update = mutation({
  args: { key: v.string(), expectedSha: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ waitingFor?: string }> => {
    assertDashboardKey(args.key);
    return requestInstall(ctx, args.expectedSha);
  },
});

export const install = internalMutation({
  args: { expectedSha: v.string() },
  handler: (ctx, args) => requestInstall(ctx, args.expectedSha),
});

/** Fetch the update without stopping Perry or changing the running checkout; false when one is already being fetched. */
async function fetchUpdate(ctx: ActionCtx): Promise<boolean> {
  const id = await ctx.runMutation(internal.updates.beginDownload, {});
  if (!id) return false;
  try {
    const found = await standing(REPO);
    const ready = await ctx.runMutation(internal.updates.finishDownload, { id, ...found });
    if (!ready && found.problem) throw new ArgumentError(found.problem);
    return ready;
  } catch (error) {
    await ctx.runMutation(internal.updates.failDownload, { id });
    throw error;
  }
}

export const download = action({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<{ ready: boolean }> => {
    assertDashboardKey(args.key);
    return { ready: await fetchUpdate(ctx) };
  },
});

/** A check this recent is as good as a new one. */
const FRESH_MS = 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type StartResult = {
  /** `current`: nothing to update to. `waiting`: handed over, and begins when Perry's work is done. `installing`: handed over, and begins now. */
  outcome: "current" | "waiting" | "installing";
  /** The version being installed. */
  sha?: string;
  waitingFor?: string;
};

/**
 * The owner's one click: look for an update unless one was just looked for, fetch it, and hand it over to be installed,
 * as soon as Perry's work is done. Every step is done here, so a page closed or reloaded partway through changes nothing,
 * and asking again while it runs joins it.
 */
export const start = action({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<StartResult> => {
    assertDashboardKey(args.key);
    if (!supervised()) throw new ArgumentError("Open the Perry app on Perry's computer and choose Update Perry in its menu.");
    let plan = await ctx.runQuery(internal.updates.plan, {});
    const handedOver = (): StartResult | null => plan.row?.requested ? { outcome: "installing", sha: plan.row.requested.target ?? plan.row.latest?.sha }
      : plan.row?.wantedAt ? { outcome: "waiting", sha: plan.row.wantedTarget ?? plan.row.latest?.sha, waitingFor: plan.busy } : null;
    const already = handedOver();
    if (already) return already;

    if (!available(plan.row) || Date.now() - (plan.row?.checkedAt ?? 0) > FRESH_MS) {
      await checkNow(ctx);
      plan = await ctx.runQuery(internal.updates.plan, {});
    }
    if (plan.row?.problem) throw new ArgumentError(updateProblem(plan.row.problem));
    if (!plan.row?.behind || !plan.row.latest) return { outcome: "current" };

    if (!(plan.row.downloaded && plan.row.downloaded.sha === plan.row.latest.sha)) {
      if (!(await fetchUpdate(ctx))) {
        // Another page is fetching it: join, rather than fail.
        const until = Date.now() + DOWNLOAD_MS;
        do { await sleep(1000); plan = await ctx.runQuery(internal.updates.plan, {}); } while (plan.row?.downloading && Date.now() < until);
      }
      plan = await ctx.runQuery(internal.updates.plan, {});
      const joined = handedOver();
      if (joined) return joined;
    }
    const sha = plan.row?.latest?.sha;
    if (!plan.row?.behind || !sha) return { outcome: "current" };
    if (plan.row.problem) throw new ArgumentError(updateProblem(plan.row.problem));
    if (plan.row.downloaded?.sha !== sha) throw new ArgumentError("The update couldn't be downloaded. Try again.");
    const { waitingFor } = await ctx.runMutation(internal.updates.install, { expectedSha: sha });
    return { outcome: waitingFor ? "waiting" : "installing", sha, waitingFor };
  },
});

export const beginDownload = internalMutation({
  args: {},
  handler: async (ctx): Promise<string | null> => {
    if (!supervised()) throw new ArgumentError("Open the Perry app on Perry's computer and choose Update Perry in its menu.");
    const row = await ctx.db.query("updates").first();
    if (!row?.behind) throw new ArgumentError("You're up to date.");
    if (row.requested || row.wantedAt || (row.downloading && Date.now() - row.downloading.at < DOWNLOAD_MS)) return null;
    const id = randomUUID();
    await ctx.db.patch(row._id, { downloading: { id, at: Date.now() }, downloaded: undefined });
    return id;
  },
});

export const failDownload = internalMutation({
  args: { id: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db.query("updates").first();
    if (row?.downloading?.id === args.id) await ctx.db.patch(row._id, { downloading: undefined });
    return null;
  },
});

/** Look for an update now, rather than waiting for the day's check. */
export const check = action({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    await checkNow(ctx);
    return null;
  },
});

export const setAuto = mutation({
  args: { key: v.string(), on: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    if (!install) throw new Error("Run pnpm run setup first.");
    await ctx.db.patch(install._id, { autoUpdate: args.on });
    return null;
  },
});

// --- The tick: checking, deciding, and reading back how an update went ------------------

export const plan = internalQuery({
  args: {},
  handler: async (ctx): Promise<{ row: Doc<"updates"> | null; auto: boolean; timezone: string; busy?: string }> => {
    const install = await ctx.db.query("installation").first();
    return { row: await ctx.db.query("updates").first(), auto: install?.autoUpdate !== false, timezone: await timezoneOf(ctx), busy: await busyWith(ctx) };
  },
});

const vStanding = {
  head: v.optional(v.string()),
  behind: v.number(),
  latest: v.optional(v.object({ sha: v.string(), title: v.string() })),
  problem: v.optional(v.string()),
};

export const finishDownload = internalMutation({
  args: { id: v.string(), ...vStanding },
  handler: async (ctx, { id, ...found }): Promise<boolean> => {
    const row = await ctx.db.query("updates").first();
    if (row?.downloading?.id !== id) return false;
    const ready = Boolean(found.behind && found.latest && !found.problem);
    await ctx.db.patch(row._id, {
      head: undefined, latest: undefined, problem: undefined, ...found, checkedAt: Date.now(), downloading: undefined,
      downloaded: ready ? { sha: found.latest!.sha, at: Date.now() } : undefined,
    });
    return ready;
  },
});

export const saveCheck = internalMutation({
  args: vStanding,
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.query("updates").first();
    const found = { ...args, checkedAt: Date.now(), ...(args.behind && !args.problem ? {} : { wantedAt: undefined, wantedTarget: undefined }) };
    if (row) await ctx.db.patch(row._id, { head: undefined, latest: undefined, problem: undefined, ...found,
      ...(row.downloaded?.sha !== args.latest?.sha || args.problem || !args.behind ? { downloaded: undefined } : {}) });
    else await ctx.db.insert("updates", found);
    return null;
  },
});

/** Hand an update to `perry run`: false when one already is. */
export const ask = internalMutation({
  args: { id: v.string(), at: v.number(), by: vUpdateBy, target: v.optional(v.string()), nightOf: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await ctx.db.query("updates").first();
    if (!row || row.requested) return false;
    await ctx.db.patch(row._id, { requested: { id: args.id, at: args.at, by: args.by, ...(args.target ? { target: args.target } : {}) }, wantedAt: undefined, wantedTarget: undefined, ...(args.nightOf ? { nightOf: args.nightOf } : {}) });
    return true;
  },
});

const vResult = v.object({
  id: v.string(), by: vUpdateBy, at: v.number(), ok: v.boolean(),
  from: v.optional(v.string()), to: v.optional(v.string()), title: v.optional(v.string()),
  error: v.optional(v.string()), log: v.optional(v.string()),
});

export const finished = internalMutation({
  args: { result: vResult },
  returns: v.null(),
  handler: async (ctx, { result }) => {
    const row = await ctx.db.query("updates").first();
    const done = {
      last: result,
      ...(row?.requested?.id === result.id ? { requested: undefined } : {}),
      // On the new version now; the next check says whether there is more.
      ...(result.ok && result.to ? { head: result.to, behind: 0, latest: undefined, downloaded: undefined } : {}),
    };
    if (row) await ctx.db.patch(row._id, done);
    else await ctx.db.insert("updates", done);
    return null;
  },
});

let checking: Promise<void> | null = null;
/** When this server last checked; the first tick after it starts checks, whatever the day's check said. */
let checkedAt = 0;

function checkNow(ctx: ActionCtx): Promise<void> {
  checking ??= standing(REPO)
    .then(async (found) => {
      checkedAt = Date.now();
      await ctx.runMutation(internal.updates.saveCheck, found);
    })
    .finally(() => { checking = null; });
  return checking;
}

/** What `perry run` left in update-result.json, if it is readable. */
function readResult(): UpdateResult | null {
  try {
    const result = JSON.parse(readFileSync(/*turbopackIgnore: true*/ PATHS.updateResult, "utf8")) as UpdateResult;
    if (typeof result.id !== "string" || typeof result.ok !== "boolean" || typeof result.at !== "number") return null;
    const text = (value: unknown, max: number) => typeof value === "string" && value ? value.slice(-max) : undefined;
    return {
      id: result.id, by: result.by === "nightly" ? "nightly" : "owner", at: result.at, ok: result.ok,
      from: text(result.from, 64), to: text(result.to, 64), title: text(result.title, 300), error: text(result.error, 1000), log: text(result.log, 6000),
    };
  } catch {
    return null;
  }
}

/** Every minute (crons.ts): how the last update went, the day's check, and whether to update now. */
export const tick = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    let plan = await ctx.runQuery(internal.updates.plan, {});
    if (plan.row?.downloading && now - plan.row.downloading.at > DOWNLOAD_MS) await ctx.runMutation(internal.updates.failDownload, { id: plan.row.downloading.id });
    const result = readResult();
    if (result && result.id !== plan.row?.last?.id) await ctx.runMutation(internal.updates.finished, { result });
    const requested = plan.row?.requested;
    if (requested && requested.id !== result?.id) {
      const waiting = existsSync(/*turbopackIgnore: true*/ PATHS.updateRequest);
      const failed = (error: string) => ctx.runMutation(internal.updates.finished, { result: { id: requested.id, by: requested.by, at: now, ok: false, error } });
      if (waiting && now - requested.at > PICKUP_MS) {
        rmSync(/*turbopackIgnore: true*/ PATHS.updateRequest, { force: true });
        await failed("The update didn't start. In the Perry app's menu, choose Troubleshooting, then Restart Perry. Then try again.");
      } else if (!waiting && now - requested.at > LOST_MS) {
        await failed("The update never said how it ended; Perry may have been stopped partway through. If anything looks wrong, choose Update Perry in the Perry app's menu.");
      }
    }
    plan = await ctx.runQuery(internal.updates.plan, {});

    const { hour, day } = ownerTime(plan.timezone, now);
    const night = plan.auto && hour === NIGHT_HOUR;
    const age = now - (plan.row?.checkedAt ?? 0);
    // At night the check is fresh, so an update is not missed, nor one done that is gone.
    if (!checkedAt || age > DAY_MS || (night && age > HOUR_MS)) {
      await checkNow(ctx);
      plan = await ctx.runQuery(internal.updates.plan, {});
    }

    const { row } = plan;
    if (!row || row.requested || row.downloading || !available(row) || !supervised()) return null;
    // Not the same failed update night after night: the owner has been told, and it is theirs now.
    const failedBefore = row.last && !row.last.ok && row.last.to === row.latest?.sha;
    const nightly = night && row.nightOf !== day && !failedBefore && !row.downloaded;
    if ((!row.wantedAt && !nightly) || plan.busy) return null;
    const request: UpdateRequest = { id: randomUUID(), at: Date.now(), by: row.wantedAt ? "owner" : "nightly", ...(row.wantedAt && row.wantedTarget ? { target: row.wantedTarget } : {}) };
    if (!(await ctx.runMutation(internal.updates.ask, { ...request, ...(request.by === "nightly" ? { nightOf: day } : {}) }))) return null;
    try {
      writeFileSync(/*turbopackIgnore: true*/ PATHS.updateRequest, JSON.stringify(request));
    } catch (error) {
      await ctx.runMutation(internal.updates.finished, { result: { ...request, at: Date.now(), ok: false, error: `Couldn't hand the update over: ${error instanceof Error ? error.message : String(error)}` } });
    }
    return null;
  },
});
