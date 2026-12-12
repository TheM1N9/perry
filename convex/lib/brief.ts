/**
 * The brief before a calendar meeting: what the owner needs from the meetings before it with the same people. Pure, so the
 * choices (who counts as the same people, which lines are decisions) are in one place (convex/meetings.ts brief reads and
 * hands rows to it).
 */
const norm = (text: string) => text.toLocaleLowerCase().replace(/\s+/g, " ").trim();

/** The earlier meetings that are this one again: the same title, or someone else in common. Newest first, at most `keep`. */
export function sameMeetings<T extends { title: string; attendees?: string[]; startedAt: number }>(event: { title: string; attendees?: string[] }, past: readonly T[], keep = 3): T[] {
  // Someone on most of the meetings is the owner (Outlook doesn't always say so): that is not "the same people".
  const seen = new Map<string, number>();
  for (const meeting of past) for (const person of new Set((meeting.attendees ?? []).map(norm))) seen.set(person, (seen.get(person) ?? 0) + 1);
  const owner = (person: string) => (seen.get(person) ?? 0) >= 5 && (seen.get(person) ?? 0) > past.length / 2;
  const people = new Set((event.attendees ?? []).map(norm).filter((person) => person && !owner(person)));
  const title = norm(event.title);
  return past
    // "Meeting" is the name an event with none is given: it names nothing.
    .filter((meeting) => (title !== "meeting" && norm(meeting.title) === title) || (meeting.attendees ?? []).some((person) => people.has(norm(person))))
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, keep);
}

/** The lines under a "Decisions" heading of a write-up, without their bullets: what was settled, as it was written. */
export function decisionsIn(markdown: string, most = 3): string[] {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => /^#{1,4}\s*decisions?\b/i.test(line.trim()));
  if (start < 0) return [];
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,4}\s/.test(line.trim())) break;
    const text = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/^>\s*/, "").trim();
    if (text) out.push(text.slice(0, 200));
    if (out.length >= most) break;
  }
  return out;
}
