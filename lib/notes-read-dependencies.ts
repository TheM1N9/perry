/** A virtual read scope; no persisted projection or second copy of note bodies. */
export const ORDINARY_NOTES = "notes:ordinary";
export const SCOPED_NOTES_WRITE = "notes:scoped-write";

/** Old/new kinds both matter when a page enters or leaves the Notes list. */
export function noteWriteTags(writes: Set<string> | undefined, ...pages: Array<Record<string, unknown> | null>) {
  if (!writes) return;
  writes.add("notes");
  writes.add(SCOPED_NOTES_WRITE);
  if (pages.some((page) => page !== null && page.kind === undefined)) writes.add(ORDINARY_NOTES);
}

/**
 * A runner found by its token (convex/runner.ts, authenticate), which every query a runner subscribes to does first.
 * Its check-in every 30 s rewrites only `lastSeenAt`; that wakes what shows who is online (any other read of
 * `runners`), never the runner's own queries, which would otherwise all be asked again by its own check-in.
 */
export const RUNNER_BY_TOKEN = "runners:by-token";
export const SCOPED_RUNNERS_WRITE = "runners:scoped-write";
const RUNNER_CLOCK_FIELDS = new Set(["lastSeenAt"]);

/** A runner written: anything but its check-in clock (or a runner added or removed) is news to its own queries. */
export function runnerWriteTags(writes: Set<string> | undefined, before: Record<string, unknown> | null, after: Record<string, unknown> | null) {
  if (!writes) return;
  writes.add("runners");
  writes.add(SCOPED_RUNNERS_WRITE);
  if (!before || !after) { writes.add(RUNNER_BY_TOKEN); return; }
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (RUNNER_CLOCK_FIELDS.has(field) || field === "_id" || field === "_creationTime") continue;
    if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) { writes.add(RUNNER_BY_TOKEN); return; }
  }
}

/** Imports/restores and older servers emit only table tags: conservatively refresh. */
export function readsChanged(reads: string[], writes: Set<string>): boolean {
  return reads.some((read) => writes.has(read)
    || (read === ORDINARY_NOTES && writes.has("notes") && !writes.has(SCOPED_NOTES_WRITE))
    || (read === RUNNER_BY_TOKEN && writes.has("runners") && !writes.has(SCOPED_RUNNERS_WRITE)));
}
