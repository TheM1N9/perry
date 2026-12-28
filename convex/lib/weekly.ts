import { lstat, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { Infer } from "convex/values";
import type { vWeeklyPolicy } from "../schema";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { dayOf } from "./jobUsage";
import { calendarPage } from "./meetings";

export type Policy = Infer<typeof vWeeklyPolicy>;
export type Plan = Doc<"autopilots">;
export type Occurrence = Doc<"autopilotRuns">;
export const DAY = 86_400_000;
const plain = (s: string) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s);
export const amount = (n: number) => Number.isSafeInteger(n) && n >= 0;
export const monthOf = (zone: string) => dayOf(Date.now(), zone).slice(0, 7);

export function validate(spec: Policy) {
  if (!spec.purpose.trim() || spec.purpose.length > 100 || !plain(spec.purpose)) throw new Error("Use a short, single-line subject.");
  if (!isAbsolute(spec.folder) || spec.folder.length > 2048 || !plain(spec.folder)) throw new Error("Choose one absolute folder path on this computer.");
  if (![spec.calendarAccount, spec.mailAccount].every(id => /^[a-zA-Z0-9_-]{1,200}$/.test(id))) throw new Error("Choose both connected accounts.");
  if (!/^[a-zA-Z0-9_+.-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(spec.recipient) || spec.recipient.length > 254) throw new Error("Enter one plain recipient email address.");
  if (!amount(spec.weekday) || spec.weekday > 6 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(spec.clock)) throw new Error("Choose a weekday and local time.");
  if (!amount(spec.endsAt) || spec.endsAt <= Date.now() || spec.endsAt > Date.now() + 366 * DAY) throw new Error("Choose an end date within the next year.");
  if (!amount(spec.maxRuns) || spec.maxRuns < 1 || spec.maxRuns > 53 || !amount(spec.maxTokens) || !amount(spec.maxSpend)
    || spec.maxTokens > 1_000_000_000 || spec.maxSpend > 100_000_000) throw new Error("Use 1–53 runs and non-negative whole token and minor currency limits.");
}

/** Pin the directory, not a mutable shortcut or a path that may be replaced.
 * A parent alias (e.g. /var on macOS) is resolved once at setup. */
export async function folderIdentity(path: string) {
  try {
    const folder = await realpath(path);
    const dir = await lstat(path, { bigint: true });
    if (!dir.isDirectory() || dir.isSymbolicLink() || folder === resolve(folder, "..")) throw new Error();
    return { folder, folderKey: `${dir.dev}:${dir.ino}:${dir.birthtimeNs}` };
  } catch {
    throw new Error("Choose an existing project directory. Links and filesystem roots are not allowed.");
  }
}

export async function checkFolder(plan: Plan) {
  const pinned = await folderIdentity(plan.folder);
  if (pinned.folder !== plan.folder || pinned.folderKey !== plan.folderKey) throw new Error("The project folder changed.");
}

/** Never read a file or follow a link. Bound even a huge directory, and fail
 * closed on replacement rather than publishing names from the wrong source. */
export async function filenames(plan: Plan, until: number) {
  await checkFolder(plan);
  const found: { at: number; name: string }[] = [];
  let entries = 0;
  for await (const file of await opendir(plan.folder)) {
    if (++entries > 256) throw new Error("Choose a smaller folder of up to 256 entries.");
    if (!file.isFile() || file.name.startsWith(".") || !/\.(md|txt)$/i.test(file.name) || !plain(file.name)) continue;
    const stat = await lstat(join(plan.folder, file.name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stat?.isFile() && stat.mtimeMs >= until - 7 * DAY && stat.mtimeMs <= until) found.push({ at: stat.mtimeMs, name: file.name.slice(0, 150) });
  }
  await checkFolder(plan);
  return found.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name)).slice(0, 15).map(f => f.name);
}

export function draftBody(files: string[], data: unknown, due: number, zone: string) {
  const page = Array.isArray(data) ? { items: data } : calendarPage(data);
  const events = page.items ?? page.events;
  if (!Array.isArray(events)) throw new Error("Could not verify calendar results.");
  const titles: string[] = [];
  for (const item of events.slice(0, 25)) {
    const title = item?.summary;
    const start = item?.start?.dateTime;
    const date = item?.start?.date;
    const inWeek = typeof start === "string" ? Date.parse(start) >= due - 7 * DAY && Date.parse(start) <= due :
      typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= dayOf(due - 7 * DAY, zone) && date <= dayOf(due, zone);
    if (inWeek && !["private", "confidential"].includes(item.visibility) && item.status !== "cancelled" &&
      typeof title === "string" && title.trim() && plain(title)) titles.push(title.trim().slice(0, 150));
  }
  if (!files.length && !titles.length) throw new Error("No recent items.");
  const list = (heading: string, items: string[]) => items.length ? [heading, ...items.map(text => `• ${text}`), ""].join("\n") : "";
  return [`Weekly update through ${dayOf(due, zone)}\n`, list("Project files updated", files), list("On the calendar", titles.slice(0, 15))].filter(Boolean).join("\n").trim();
}

export const history = (row: Pick<Occurrence, "history">, event: string) =>
  [...row.history.slice(-19), { at: Date.now(), event }];

export async function monthly(ctx: QueryCtx, plan: Plan, month = monthOf(plan.zone)) {
  const rows = await ctx.db.query("autopilotRuns").withIndex("by_month", q => q.eq("planId", plan._id).eq("month", month)).take(65);
  // The normal weekly cadence yields at most six starts. Never authorize
  // against an incomplete total, even with repeated edits or manual skips.
  const usage = { tokens: 0, heldTokens: 0, minor: 0, heldMinor: 0 };
  for (const { usage: u } of rows) {
    usage.tokens += u.tokens;
    usage.heldTokens += u.heldTokens;
    usage.minor += u.minor;
    usage.heldMinor += u.heldMinor;
  }
  return { ...usage, complete: rows.length < 65 };
}

export type Quote = { step: string; minor?: number; currency: string; tokens: number };

/** One SQLite mutation reserves the upper bound for the whole step. Zero
 * cost is explicit. Absent or unverified cost never passes as free. */
export async function reserveStep(ctx: MutationCtx, plan: Plan, run: Occurrence, quote: Quote) {
  const { step, tokens, minor, currency } = quote;
  if (!/^[\w-]{1,48}$/.test(step) || run.steps.length >= 16 || run.steps.some(s => s.step === step)) return false;
  const total = await monthly(ctx, plan);
  // An already prepared free draft can still be approved across midnight.
  if (!total.complete || ((tokens !== 0 || minor !== 0) && run.month !== monthOf(plan.zone)) || currency !== plan.currency || minor === undefined || !amount(minor)
    || !amount(tokens) || tokens > plan.maxTokens - total.tokens - total.heldTokens || minor > plan.maxSpend - total.minor - total.heldMinor) {
    await ctx.db.patch(run._id, { history: history(run, "Waiting · price, currency or remaining allowance could not be verified") });
    return false;
  }
  const u = run.usage;
  await ctx.db.patch(run._id, {
    usage: { ...u, heldMinor: u.heldMinor + minor, heldTokens: u.heldTokens + tokens },
    steps: [...run.steps, { step, tokens, minor, state: "held" }],
    history: history(run, `Reserved ${step} · ${tokens} tokens · ${minor} minor ${currency} units`),
  });
  return true;
}

/** A failed attempt can still consume part of its reservation. Late receipts
 * settle the original month, even after revocation. Unknown cost stays held. */
export async function settleStep(ctx: MutationCtx, run: Occurrence, step: string, tokens: number, minor: number, failed: boolean) {
  const held = run.steps.find(s => s.step === step && s.state === "held");
  if (!held || !amount(minor) || !amount(tokens) || minor > held.minor || tokens > held.tokens) return false;
  const u = run.usage;
  await ctx.db.patch(run._id, {
    usage: { ...u, minor: u.minor + minor, tokens: u.tokens + tokens, heldMinor: u.heldMinor - held.minor, heldTokens: u.heldTokens - held.tokens },
    steps: run.steps.map(s => s.step === step ? { step, tokens, minor, state: failed ? "failed" : "finished" } : s),
    history: history(run, `${step} ${failed ? "failed" : "completed"} · ${tokens} tokens · ${minor} minor ${u.currency} units`),
  });
  return true;
}
