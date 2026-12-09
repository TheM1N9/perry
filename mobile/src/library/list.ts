/**
 * What the Library tab shows and in which words, as the desktop's Library and Meetings say it
 * (components/dashboard/screens/library.tsx, meetings.tsx): files filtered by who made them, found by name, and
 * grouped by how recent they are, in the words of the desktop's When filter; meetings by day (Today, Yesterday, then
 * the date), with their time, length and how a write-up stands.
 */
import type { LibraryItem } from "@/convex/library";
import { FROM, SINCE } from "@/convex/lib/library";
import type { MeetingSummary } from "@/convex/meetings";

export type Who = "all" | "perry" | "owner";
export const WHO: ReadonlyArray<{ value: Who; label: string }> = [
  { value: "all", label: "All" }, { value: "perry", label: "Made by Perry" }, { value: "owner", label: "From you" },
];

/** The files shown: who made them, and every word typed in their name. */
export function filesShown(items: readonly LibraryItem[], who: Who, search: string): LibraryItem[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => (who === "all" || item.by === who) && words.every((word) => item.name.toLowerCase().includes(word)));
}

const DAY = 86_400_000;
/** The desktop's When words: Today, then the past week, month and year, then the rest. */
const RECENCY = [
  { title: "Today", days: 0 }, { title: "Past week", days: SINCE.week }, { title: "Past month", days: SINCE.month }, { title: "Past year", days: SINCE.year },
] as const;

/** Files by how recent they are, newest first, as they come. */
export function byRecency(items: readonly LibraryItem[], now: number): Array<{ title: string; items: LibraryItem[] }> {
  const today = new Date(now).setHours(0, 0, 0, 0);
  const groups: Array<{ title: string; items: LibraryItem[] }> = [];
  for (const item of items) {
    const title = item.createdAt >= today ? "Today" : RECENCY.slice(1).find(({ days }) => item.createdAt >= now - days * DAY)?.title ?? "Earlier";
    if (groups.at(-1)?.title === title) groups.at(-1)!.items.push(item);
    else groups.push({ title, items: [item] });
  }
  return groups;
}

/** "PDF", "PNG": the end of its name, as the desktop's tile shows it. */
export const extension = (name: string) => (name.includes(".") ? name.split(".").pop()!.toUpperCase().slice(0, 5) : "");

/** Where it came from, without saying it twice: "Telegram", not "Telegram · Telegram" (the desktop's fromLabel). */
export function fromLabel(item: LibraryItem): string {
  const label = item.source.label;
  return item.from === "folder" || label === "Chat" || label.toLowerCase().includes(FROM[item.from].toLowerCase()) ? FROM[item.from] : `${FROM[item.from]} · ${label}`;
}

/** The chat a file came from, when it is still there. */
export function sourceChat(item: LibraryItem): string | null {
  const id = item.source.href?.match(/^\/chat\/([\w-]{1,100})$/)?.[1];
  return id ?? null;
}

/** A file's date on its tile: its time today, otherwise its day. */
export function fileDate(at: number, now: number): string {
  const date = new Date(at);
  if (date.toDateString() === new Date(now).toDateString()) return timeOf(at);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) });
}

export const timeOf = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** "32 min", "1 h 5 min": how long a finished call ran. */
export function lengthOf(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

/** Today, Yesterday, then the date: the day headings of the list. */
export function dayOf(at: number, now: number) {
  const day = new Date(at).setHours(0, 0, 0, 0);
  const today = new Date(now).setHours(0, 0, 0, 0);
  if (day === today) return "Today";
  if (day === new Date(today).setDate(new Date(today).getDate() - 1)) return "Yesterday";
  const date = new Date(at);
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) });
}

/** Only what isn't simply done: a finished meeting says nothing about itself. */
export const MEETING_STATUS = { asked: "Waiting for your computer", listening: "Recording", writing: "Writing notes…", done: null, failed: "Needs attention" } as const;

/** Meetings by day, newest first. */
export function meetingDays(meetings: readonly MeetingSummary[], now: number): Array<{ day: string; meetings: MeetingSummary[] }> {
  const days: Array<{ day: string; meetings: MeetingSummary[] }> = [];
  for (const meeting of meetings) {
    const day = dayOf(meeting.startedAt, now);
    if (days.at(-1)?.day === day) days.at(-1)!.meetings.push(meeting);
    else days.push({ day, meetings: [meeting] });
  }
  return days;
}

/** When and how long, on its page: "Thu, Dec 4, 3:15 PM · 32 min". */
export function meetingWhen(meeting: Pick<MeetingSummary, "startedAt" | "endedAt">): string {
  const when = new Date(meeting.startedAt).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return meeting.endedAt !== undefined ? `${when} · ${lengthOf(meeting.endedAt - meeting.startedAt)}` : when;
}
