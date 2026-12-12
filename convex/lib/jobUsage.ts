/**
 * What a scheduled job's runs used, kept on the job as one entry per day for the last week (jobs.finished writes
 * it, the dashboard reads it). The run records hold each run's own numbers; this is the small rollup that lets the
 * Work page total a job without reading its runs, and it is bounded: at most KEEP_DAYS entries, older ones dropped.
 */

/** Days kept: today and the six before. */
export const KEEP_DAYS = 7;
/** A job counts as far above its usual use at this many times it. */
export const HIGH_TIMES = 3;
/** Never flagged under this many tokens in a day: small numbers triple by chance. */
export const HIGH_FLOOR = 200_000;

/** One day of a job's runs, on the owner's calendar: input includes the cache's read and write. */
export type DayUse = { day: string; runs: number; input: number; cacheRead: number; cacheWrite?: number; output: number };
export type JobUse = { days: DayUse[]; /** The newest run's tokens. */ last?: number };
/** A run's usage as the run record keeps it (convex/schema.ts, vUsage). */
export type RunUsage = { inputTokens?: number; cachedInputTokens?: number; cacheWriteTokens?: number; outputTokens?: number };

/** The owner's date, "2026-12-12": sorts as text. */
export const dayOf = (at: number, timezone: string) => new Date(at).toLocaleDateString("en-CA", { timeZone: timezone });
const DAY_MS = 86_400_000;
export const tokensOf = (day: Pick<DayUse, "input" | "output">) => day.input + day.output;

/** The rollup with one more run in it; the same rollup when the engine reported no tokens. */
export function addRun(use: JobUse | undefined, usage: RunUsage | undefined, at: number, timezone: string): JobUse | undefined {
  if (!usage || (usage.inputTokens === undefined && usage.outputTokens === undefined)) return undefined;
  const day = dayOf(at, timezone);
  const oldest = dayOf(at - (KEEP_DAYS - 1) * DAY_MS, timezone);
  const days = (use?.days ?? []).filter((entry) => entry.day >= oldest).map((entry) => ({ ...entry }));
  const entry = days.find((item) => item.day === day) ?? (days[days.length] = { day, runs: 0, input: 0, cacheRead: 0, output: 0 });
  entry.runs += 1;
  entry.input += usage.inputTokens ?? 0;
  entry.cacheRead += usage.cachedInputTokens ?? 0;
  entry.output += usage.outputTokens ?? 0;
  if (usage.cacheWriteTokens !== undefined) entry.cacheWrite = (entry.cacheWrite ?? 0) + usage.cacheWriteTokens;
  return { days: days.sort((a, b) => a.day.localeCompare(b.day)), last: (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) };
}

export type Total = { runs: number; tokens: number; input: number; cacheRead: number; cacheWrite?: number; output: number };
export type JobUseView = {
  today: Total; week: Total; last?: number;
  /** Today is far above the job's other days: per run, or in all. */
  high?: boolean;
};

const total = (days: DayUse[]): Total => {
  const sum: Total = { runs: 0, tokens: 0, input: 0, cacheRead: 0, output: 0 };
  for (const day of days) {
    sum.runs += day.runs; sum.tokens += tokensOf(day); sum.input += day.input; sum.cacheRead += day.cacheRead; sum.output += day.output;
    if (day.cacheWrite !== undefined) sum.cacheWrite = (sum.cacheWrite ?? 0) + day.cacheWrite;
  }
  return sum;
};

/** What the Work page shows; undefined for a job whose engine has reported nothing in the last week. */
export function summarize(use: JobUse | undefined, now: number, timezone: string): JobUseView | undefined {
  if (!use) return undefined;
  const today = dayOf(now, timezone);
  const oldest = dayOf(now - (KEEP_DAYS - 1) * DAY_MS, timezone);
  const week = use.days.filter((day) => day.day >= oldest);
  if (!week.length) return undefined;
  const todays = total(week.filter((day) => day.day === today));
  const before = week.filter((day) => day.day < today);
  const usual = total(before);
  const high = before.length > 0 && todays.tokens >= HIGH_FLOOR
    && (todays.tokens / todays.runs >= HIGH_TIMES * (usual.tokens / usual.runs) || todays.tokens >= HIGH_TIMES * (usual.tokens / before.length));
  return { today: todays, week: total(week), ...(use.last !== undefined ? { last: use.last } : {}), ...(high ? { high: true } : {}) };
}
