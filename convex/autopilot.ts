import { hostname } from "node:os";
import { CronDate } from "cron-parser";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { handle } from "./lib/sync";
import { checkFolder, DAY, draftBody, filenames, folderIdentity, history, monthly, monthOf, reserveStep, settleStep, validate,
  type Occurrence, type Plan, type Policy } from "./lib/weekly";
import { nextRun, timezoneOf } from "./jobs";
import { pausedAt } from "./pause";
import { vWeeklyPolicy } from "./schema";
import { weeklyConnection } from "./composio";

const MAX_PLANS = 20;
const GRACE = 60 * 60_000;
const IN_FLIGHT = 5 * 60_000;
const runArg = { runId: v.id("autopilotRuns") };
const beginArgs = { id: v.id("autopilots"), version: v.number(), due: v.number() };
const device = () => handle()?.device() ?? "";
const primary = () => !handle()?.enabled() || !!handle()?.primary();

function following(plan: Pick<Policy, "clock" | "weekday" | "endsAt">, zone: string, after: number) {
  const [hour, minute] = plan.clock.split(":").map(Number);
  const due = nextRun(`${minute} ${hour} * * ${plan.weekday}`, zone, after);
  return due < plan.endsAt ? due : undefined;
}

/** Every effect, including a delayed callback, must still own this occurrence. */
async function live(ctx: QueryCtx, runId: Id<"autopilotRuns">, state: Occurrence["state"]) {
  const run = await ctx.db.get(runId);
  if (!run || run.state !== state || !run.deadline || run.deadline <= Date.now()) return null;
  const plan = await ctx.db.get(run.planId);
  if (!plan || plan.status !== "active" || plan.current !== run._id || plan.version !== run.version || plan.started > plan.maxRuns ||
    plan.executor !== device() || run.executor !== plan.executor || !primary() || plan.endsAt <= Date.now() || plan.mailAccount !== run.mailAccount ||
    plan.recipient !== run.recipient || plan.purpose !== run.subject || await pausedAt(ctx)) return null;
  return { plan, run };
}

async function close(ctx: MutationCtx, run: Occurrence, state: Occurrence["state"], event: string) {
  await ctx.db.patch(run._id, { state, deadline: undefined, history: history(run, event),
    // A review needs its exact text. Retain no private notes after cancellation.
    ...(state === "cancelled" || state === "declined" ? { body: undefined } : {}) });
  const plan = await ctx.db.get(run.planId);
  if (plan?.current === run._id) await ctx.db.patch(plan._id, { current: undefined,
    ...(!plan.nextAt || plan.endsAt <= Date.now() ? { status: "ended" as const } : {}) });
}

/** A committed provider claim cannot be undone. Keep its final receipt
 * attached to the original version even if the plan is edited meanwhile. */
async function cancel(ctx: MutationCtx, plan: Plan, reason: string) {
  const run = plan.current && await ctx.db.get(plan.current);
  if (!run) return;
  if (run.state === "dispatching") {
    await ctx.db.patch(run._id, { history: history(run, reason + " · send was already dispatched and cannot be recalled") });
    return;
  }
  await close(ctx, run, "cancelled", reason + (run.state === "reading" ? " · calendar read already started" : " · nothing sent"));
}

/** Resolve the date and the source where the schedule will run. A phone
 * visiting another timezone must preview the same last day as the computer. */
export const preview = query({
  args: { key: v.string(), id: v.optional(v.id("autopilots")), policy: v.object({ ...vWeeklyPolicy.fields, endsAt: v.string() }) },
  handler: async (ctx, { key, id, policy }) => {
    assertDashboardKey(key);
    const executor = device();
    const plan = id && await ctx.db.get(id);
    if (!executor || !primary() || (id && plan?.executor !== executor) || await pausedAt(ctx)) throw new Error("Use the active main computer.");
    const zone = plan?.zone ?? await timezoneOf(ctx);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(policy.endsAt)) throw new Error("Choose an end date.");
    const date = new CronDate(policy.endsAt, zone);
    date.setEndOfDay();
    const spec = { ...policy, endsAt: date.getTime() };
    validate(spec);
    const { folder, folderKey } = await folderIdentity(spec.folder);
    return { policy: { ...spec, folder }, zone, executor, folderKey };
  },
});

export const save = mutation({
  args: { key: v.string(), id: v.optional(v.id("autopilots")), version: v.optional(v.number()), policy: vWeeklyPolicy, now: v.optional(v.boolean()),
    executor: v.string(), zone: v.string(), folderKey: v.string() },
  handler: async (ctx, args): Promise<Id<"autopilots">> => {
    assertDashboardKey(args.key);
    const executor = device();
    if (!executor || !primary() || await pausedAt(ctx)) throw new Error("Set this up on the active main computer while Perry is running.");
    const existing = args.id && await ctx.db.get(args.id);
    if (args.id && (!existing || existing.executor !== executor || existing.version !== args.version ||
      existing.status === "revoked" || existing.status === "ended")) throw new Error("This schedule changed. Reopen it before editing.");
    if (!existing && (await enabled(ctx)).length >= MAX_PLANS) throw new Error("This computer supports 20 open schedules. Stop one before adding another.");
    const spec = args.policy;
    validate(spec);
    if (existing && (spec.currency !== existing.currency || spec.maxRuns <= existing.started)) throw new Error("Keep the currency and allow at least one more run.");
    const pinned = await folderIdentity(spec.folder);
    const zone = existing?.zone ?? await timezoneOf(ctx);
    if (args.executor !== executor || args.zone !== zone || pinned.folder !== spec.folder || pinned.folderKey !== args.folderKey) {
      throw new Error("The computer, folder or timezone changed. Review the schedule again.");
    }
    const now = Date.now();
    // Only initial setup offers a draft now. The next selected weekday
    // may be less than seven days away, even across a daylight-saving change.
    const nextAt = !existing && args.now ? now : following(spec, zone, Math.max(now, existing?.lastDue ?? 0));
    if (!nextAt || nextAt >= spec.endsAt) throw new Error("Choose a time before the end date.");
    const fields = { ...spec, ...pinned, owner: "owner" as const, executor, zone, version: (existing?.version ?? 0) + 1,
      started: existing?.started ?? 0, status: existing?.status === "paused" ? "paused" as const : "active" as const, nextAt };
    if (existing) {
      await cancel(ctx, existing, "Scope edited");
      await ctx.db.patch(existing._id, { ...fields, current: undefined });
      return existing._id;
    }
    const id = await ctx.db.insert("autopilots", fields);
    if (args.now) await ctx.scheduler.runAfter(0, internal.autopilot.begin, { id, version: fields.version, due: nextAt });
    return id;
  },
});

function receipt(plan: Plan, due: number, event: string, counted: boolean) {
  return {
    planId: plan._id, executor: plan.executor, version: plan.version, due, month: monthOf(plan.zone), revision: 1, subject: plan.purpose,
    recipient: plan.recipient, mailAccount: plan.mailAccount, history: [{ at: Date.now(), event }], steps: [],
    usage: { runs: Number(counted), tokens: 0, minor: 0, heldTokens: 0, heldMinor: 0, currency: plan.currency },
  };
}

async function skip(ctx: MutationCtx, plan: Plan, due: number, reason: string) {
  const nextAt = following(plan, plan.zone, Math.max(Date.now(), due));
  await ctx.db.insert("autopilotRuns", { ...receipt(plan, due, reason, false), state: "skipped" });
  // Edits and resume recalculate the next weekday. A skipped date, even in
  // the future, is already accounted for and cannot be scheduled again.
  // The draft already in review keeps the expiry the owner saw.
  await ctx.db.patch(plan._id, { nextAt, lastDue: Math.max(due, plan.lastDue ?? 0), ...(!nextAt && !plan.current ? { status: "ended" as const } : {}) });
}

export const control = mutation({
  args: { key: v.string(), id: v.id("autopilots"), version: v.number(), due: v.optional(v.number()), action: v.union(v.literal("pause"), v.literal("resume"), v.literal("skip"), v.literal("stop"), v.literal("revoke")) },
  handler: async (ctx, { key, id, version, action, due }) => {
    assertDashboardKey(key);
    const plan = await ctx.db.get(id);
    if (!plan || plan.executor !== device() || plan.version !== version || ["ended", "revoked"].includes(plan.status)) return false;
    if (action === "skip") {
      if (plan.status !== "active" || !plan.nextAt || plan.nextAt !== due) return false;
      await skip(ctx, plan, plan.nextAt, "Owner skipped this occurrence");
      return true;
    }
    if (action === "resume") {
      if (plan.status !== "paused" || !primary() || await pausedAt(ctx) || plan.started >= plan.maxRuns) return false;
      const nextAt = following(plan, plan.zone, Math.max(Date.now(), plan.lastDue ?? 0));
      if (!nextAt) return false;
      await ctx.db.patch(id, { status: "active", version: version + 1, nextAt });
      return true;
    }
    if (action === "pause" && plan.status === "paused") return false;
    await cancel(ctx, plan, action === "revoke" ? "Permission revoked" : action === "stop" ? "Owner stopped schedule" : "Owner paused schedule");
    const status = action === "revoke" ? "revoked" : action === "pause" && plan.started < plan.maxRuns ? "paused" : "ended";
    await ctx.db.patch(id, { version: version + 1, status, nextAt: undefined, current: undefined });
    return true;
  },
});

export const stopPending = internalMutation({
  args: {},
  handler: async ctx => {
    const plans = await schedules(ctx, "active").take(MAX_PLANS);
    for (const plan of plans) await cancel(ctx, plan, "Perry paused");
  },
});

async function start(ctx: MutationCtx, id: Id<"autopilots">, version: number, due: number) {
  const plan = await ctx.db.get(id);
  const now = Date.now();
  if (!plan || plan.status !== "active" || plan.version !== version || plan.executor !== device() || !primary()
    || plan.nextAt !== due || due > now || plan.endsAt <= now || plan.started >= plan.maxRuns) return null;
  if (now - due > GRACE || await pausedAt(ctx) || plan.current) {
    await skip(ctx, plan, due, "Missed or busy · no catch-up or charge");
    return null;
  }
  const started = plan.started + 1;
  // An immediate first draft also covers a start within the scheduler's
  // one-hour window. Keep that slot accounted for across edits and resume.
  const slot = following(plan, plan.zone, due);
  const coversSlot = started === 1 && slot !== undefined && slot <= due + GRACE;
  const lastDue = coversSlot ? slot : due;
  const nextAt = started >= plan.maxRuns ? undefined : coversSlot ? following(plan, plan.zone, lastDue) : slot;
  const runId = await ctx.db.insert("autopilotRuns", {
    ...receipt(plan, due, coversSlot ? "First draft also covers the upcoming weekly start" : "Started read-only preparation", true),
    state: "preparing", deadline: Math.min(plan.endsAt, now + IN_FLIGHT),
  });
  await ctx.db.patch(id, { current: runId, started, nextAt, lastDue });
  await ctx.scheduler.runAfter(0, internal.autopilot.prepare, { runId });
  return runId;
}

export const begin = internalMutation({
  args: beginArgs,
  handler: (ctx, { id, version, due }) => start(ctx, id, version, due),
});

/** Piggyback on jobs.tick. No new timer or subscription while idle. */
export const tick = internalMutation({
  args: {},
  handler: async ctx => {
    const now = Date.now();
    const executor = device();
    if (!executor) return;
    const stale = await ctx.db.query("autopilotRuns").withIndex("by_executor_deadline", q =>
      q.eq("executor", executor).gt("deadline", 0).lte("deadline", now)).take(MAX_PLANS);
    for (const run of stale) {
      if (run.state === "dispatching") await close(ctx, run, "uncertain", "No receipt · check Sent before taking any action. No retry.");
      else await close(ctx, run, "cancelled", "Window expired · nothing sent");
    }
    for (const status of ["active", "paused"] as const) {
      const ended = await ctx.db.query("autopilots").withIndex("by_executor_end", q =>
        q.eq("executor", executor).eq("status", status).lte("endsAt", now)).take(MAX_PLANS);
      for (const plan of ended) {
        await cancel(ctx, plan, "End date reached");
        await ctx.db.patch(plan._id, { status: "ended", nextAt: undefined, current: undefined });
      }
    }
    if (!primary()) return;
    const plans = await ctx.db.query("autopilots").withIndex("by_executor_due", q =>
      q.eq("executor", executor).eq("status", "active").gt("nextAt", 0).lte("nextAt", now)).take(8);
    for (const plan of plans) if (plan.nextAt) await start(ctx, plan._id, plan.version, plan.nextAt);
  },
});

/** Internal allowance accounting, shared by the fixed steps and delegated
 * estimates. Neither a quote nor a settlement grants access to a provider. */
export const reserve = internalMutation({
  args: { ...runArg, step: v.string(), tokens: v.number(), minor: v.optional(v.number()), currency: v.string() },
  handler: async (ctx, args) => {
    const found = await live(ctx, args.runId, "preparing");
    return !!found && await reserveStep(ctx, found.plan, found.run, { ...args, step: "task-" + args.step });
  },
});

export const settle = internalMutation({
  args: { ...runArg, step: v.string(), tokens: v.number(), minor: v.number(), failed: v.boolean() },
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    return !!run && await settleStep(ctx, run, "task-" + args.step, args.tokens, args.minor, args.failed);
  },
});

export const editDraft = mutation({
  args: { key: v.string(), ...runArg, revision: v.number(), body: v.string() },
  handler: async (ctx, { key, runId, revision, body }) => {
    assertDashboardKey(key);
    const found = await live(ctx, runId, "review");
    if (!found || found.run.revision !== revision) return false;
    if (!body.trim() || body.length > 6000) throw new Error("Use plain text up to 6,000 characters.");
    if (/[\p{Cf}\u0000-\u0008\u000b-\u001f\u007f]/u.test(body)) throw new Error("Remove hidden formatting and control characters. Tabs and line breaks are supported.");
    await ctx.db.patch(runId, { revision: revision + 1, body, history: history(found.run, "Owner edited draft") });
    return true;
  },
});

export const decide = mutation({
  args: { key: v.string(), ...runArg, revision: v.number(), choice: v.union(v.literal("approve"), v.literal("decline")) },
  handler: async (ctx, { key, runId, revision, choice }) => {
    assertDashboardKey(key);
    const found = await live(ctx, runId, "review");
    if (!found || found.run.revision !== revision || !found.run.body) return false;
    if (choice === "decline") await close(ctx, found.run, "declined", "Owner declined · nothing sent");
    else {
      await ctx.db.patch(runId, { state: "approved", deadline: Math.min(found.run.deadline!, Date.now() + IN_FLIGHT),
        history: history(found.run, `Owner approved revision ${revision} for ${found.run.recipient}`) });
      await ctx.scheduler.runAfter(0, internal.autopilot.deliver, { runId });
    }
    return true;
  },
});

const stageArg = { ...runArg, send: v.boolean() };
export const inspect = internalQuery({
  args: stageArg,
  handler: (ctx, { runId, send }) => live(ctx, runId, send ? "approved" : "preparing"),
});

/** The only two provider calls. Both fixed operations use zero model tokens
 * and have no paid add-on. No purchase or unpriced action is available. */
export const claim = internalMutation({
  args: stageArg,
  handler: async (ctx, { runId, send }) => {
    const found = await live(ctx, runId, send ? "approved" : "preparing");
    if (!found) return false;
    const { plan, run } = found;
    if (!await reserveStep(ctx, plan, run, {
      step: send ? "send" : "calendar", minor: 0, tokens: 0, currency: plan.currency,
    })) return false;
    await ctx.db.patch(runId, {
      state: send ? "dispatching" : "reading", deadline: Date.now() + IN_FLIGHT,
      history: history((await ctx.db.get(runId))!, send ? "Dispatched approved message to Gmail" : "Requested titles from primary calendar"),
    });
    return true;
  },
});

export const failBeforeClaim = internalMutation({
  args: stageArg,
  handler: async (ctx, { runId, send }) => {
    const found = await live(ctx, runId, send ? "approved" : "preparing");
    if (found) await close(ctx, found.run, "failed", "Folder, account or tool could not be verified · nothing sent");
  },
});

export const prepared = internalMutation({
  args: { ...runArg, body: v.optional(v.string()) },
  handler: async (ctx, { runId, body }) => {
    const found = await live(ctx, runId, "reading");
    if (!found) return;
    const { plan } = found;
    await settleStep(ctx, found.run, "calendar", 0, 0, !body);
    const run = (await ctx.db.get(runId))!;
    if (!body) return close(ctx, run, "failed", "No eligible items or calendar unavailable · nothing sent");
    await ctx.db.patch(runId, { state: "review", body,
      deadline: Math.min(plan.endsAt, plan.nextAt ?? Infinity, run.due + 7 * DAY),
      history: history(run, "Draft ready · waiting for your review") });
  },
});

export const delivered = internalMutation({
  args: { ...runArg, outcome: v.union(v.literal("sent"), v.literal("uncertain"), v.literal("failed")) },
  handler: async (ctx, { runId, outcome }) => {
    const run = await ctx.db.get(runId);
    if (!run || run.state !== "dispatching") return;
    await settleStep(ctx, run, "send", 0, 0, outcome !== "sent");
    await close(ctx, (await ctx.db.get(runId))!, outcome, outcome === "sent" ? "Gmail accepted the approved message" :
      outcome === "uncertain" ? "No receipt · check Sent. Perry will not retry." : "Gmail rejected the message · no retry");
  },
});

export const prepare = internalAction({
  args: runArg,
  handler: async (ctx, { runId }): Promise<void> => {
    const step = { runId, send: false };
    const found = await ctx.runQuery(internal.autopilot.inspect, step);
    if (!found) return;
    const { plan, run } = found;
    let claimed = false;
    let body: string | undefined;
    try {
      const connection = await weeklyConnection(ctx, plan, false);
      if (!await ctx.runQuery(internal.autopilot.inspect, step)) return;
      const files = await filenames(plan, run.due);
      const args = { calendarId: "primary", timeMin: new Date(run.due - 7 * DAY).toISOString(),
        timeMax: new Date(run.due).toISOString(), singleEvents: true, orderBy: "startTime", maxResults: 25 };
      claimed = await ctx.runMutation(internal.autopilot.claim, step);
      if (!claimed) return;
      const result = await connection.dispatch("GOOGLECALENDAR_EVENTS_LIST", plan.calendarAccount, args);
      if (result.successful) body = draftBody(files, result.data, run.due, plan.zone);
    } catch {
      if (!claimed) { await ctx.runMutation(internal.autopilot.failBeforeClaim, step); return; }
    }
    await ctx.runMutation(internal.autopilot.prepared, { runId, body });
  },
});

export const deliver = internalAction({
  args: runArg,
  handler: async (ctx, { runId }): Promise<void> => {
    const step = { runId, send: true };
    const found = await ctx.runQuery(internal.autopilot.inspect, step);
    if (!found?.run.body) return;
    let claimed = false;
    let outcome: "sent" | "failed" | "uncertain" = "uncertain";
    try {
      const { run, plan } = found;
      const connection = await weeklyConnection(ctx, plan, true);
      await checkFolder(plan);
      const args = { recipient_email: run.recipient, subject: run.subject, body: run.body, is_html: false, include_signature: false };
      claimed = await ctx.runMutation(internal.autopilot.claim, step);
      if (!claimed) return;
      const response = await connection.dispatch("GMAIL_SEND_EMAIL", run.mailAccount, args);
      outcome = response.successful ? "sent" : "failed";
    } catch {
      if (!claimed) { await ctx.runMutation(internal.autopilot.failBeforeClaim, step); return; }
    }
    await ctx.runMutation(internal.autopilot.delivered, { runId, outcome });
  },
});

function schedules(ctx: QueryCtx, status: Plan["status"]) {
  return ctx.db.query("autopilots").withIndex("by_executor_end", q => q.eq("executor", device()).eq("status", status));
}

async function enabled(ctx: QueryCtx) {
  return [...await schedules(ctx, "active").take(MAX_PLANS), ...await schedules(ctx, "paused").take(MAX_PLANS)];
}

export const list = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    assertDashboardKey(key);
    const plans = await enabled(ctx);
    for (const status of ["ended", "revoked"] as const) {
      plans.push(...await schedules(ctx, status).order("desc").take(5));
    }
    const items = await Promise.all(plans.map(async plan => {
      const runs = await ctx.db.query("autopilotRuns").withIndex("by_plan", q => q.eq("planId", plan._id)).order("desc").take(8);
      const current = plan.current ? await ctx.db.get(plan.current) : null;
      return { plan, current, totals: await monthly(ctx, plan), runs: runs.map(({ _id, due, version, state, history, usage, recipient, mailAccount }) =>
        ({ _id, due, version, state, history, usage, recipient, mailAccount })) };
    }));
    return { computer: hostname(), zone: await timezoneOf(ctx), executor: device(), available: !!device() && primary() && !await pausedAt(ctx), items };
  },
});
