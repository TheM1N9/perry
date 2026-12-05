/**
 * The Library's lists as last seen, kept on the phone, so the tab paints at once and a cold start without a
 * connection still shows them, read only, as the Board and the To-dos tab do (src/board/cache.ts,
 * src/todos/cache.ts). Only what the lists say about each file and meeting: never a file's bytes (those are in the
 * download cache, files.ts). The notes and transcripts of the meetings opened last are kept too, so their pages
 * paint at once and read offline. Kept for the server they came from; unpairing clears them.
 */
import type { LibraryItem } from "@/convex/library";
import type { MeetingSegment, MeetingSummary, MeetingView } from "@/convex/meetings";
import { clearKept, readKept, writeKept } from "~/chats/kept";

const FILES = "library-files";
const MEETINGS = "library-meetings";
/** The newest this many of each are kept. */
const KEEP = 300;

export async function readKeptFiles(serverId: string): Promise<LibraryItem[] | null> {
  const saved = await readKept<{ serverId?: string; items?: LibraryItem[] }>(FILES);
  return saved?.serverId === serverId && Array.isArray(saved.items) ? saved.items : null;
}

export function writeKeptFiles(serverId: string, items: readonly LibraryItem[]) {
  writeKept(FILES, { serverId, items: items.slice(0, KEEP) });
}

export async function readKeptMeetings(serverId: string): Promise<MeetingSummary[] | null> {
  const saved = await readKept<{ serverId?: string; meetings?: MeetingSummary[] }>(MEETINGS);
  return saved?.serverId === serverId && Array.isArray(saved.meetings) ? saved.meetings : null;
}

export function writeKeptMeetings(serverId: string, meetings: readonly MeetingSummary[]) {
  writeKept(MEETINGS, { serverId, meetings: meetings.slice(0, KEEP) });
}

const PAGES = "library-meeting-pages";
/** The meetings opened last whose notes and transcript are kept. */
const KEEP_PAGES = 20;

export type KeptMeetingPage = { id: string; meeting?: MeetingView; transcript?: MeetingSegment[] };
type Pages = { serverId: string; pages: KeptMeetingPage[] };

/** The kept pages, read once, newest first; replaced whole on each change, and dropped on unpairing. */
let pages: Promise<Pages> | null = null;
const loadPages = (serverId: string) => {
  pages ??= readKept<Pages>(PAGES).then((saved) => saved && Array.isArray(saved.pages) ? saved : { serverId, pages: [] });
  return pages.then((saved) => saved.serverId === serverId ? saved : { serverId, pages: [] });
};

export async function readKeptMeetingPage(serverId: string, id: string): Promise<KeptMeetingPage | null> {
  return (await loadPages(serverId)).pages.find((page) => page.id === id) ?? null;
}

/** What Perry just said of a meeting, kept as its newest page; written only when it changed. */
export function keepMeetingPage(serverId: string, id: string, part: Omit<KeptMeetingPage, "id">) {
  const next = loadPages(serverId).then((saved) => {
    const was = saved.pages.find((page) => page.id === id);
    const page = { ...was, ...part, id };
    if (was && saved.pages[0] === was && JSON.stringify(page) === JSON.stringify(was)) return saved;
    const kept = { serverId, pages: [page, ...saved.pages.filter((other) => other.id !== id)].slice(0, KEEP_PAGES) };
    writeKept(PAGES, kept);
    return kept;
  });
  pages = next;
}

/** A meeting deleted: its page goes. */
export function forgetMeetingPage(serverId: string, id: string) {
  pages = loadPages(serverId).then((saved) => {
    if (!saved.pages.some((page) => page.id === id)) return saved;
    const kept = { serverId, pages: saved.pages.filter((page) => page.id !== id) };
    writeKept(PAGES, kept);
    return kept;
  });
}

export function clearKeptLibrary() {
  clearKept(FILES);
  clearKept(MEETINGS);
  clearKept(PAGES);
  pages = null;
}
