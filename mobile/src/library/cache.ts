/**
 * The Library's lists as last seen, kept on the phone, so the tab paints at once and a cold start without a
 * connection still shows them, read only, as the Board and the To-dos tab do (src/board/cache.ts,
 * src/todos/cache.ts). Only what the lists say about each file and meeting: never a file's bytes (those are in the
 * download cache, files.ts). Kept for the server they came from; unpairing clears them.
 */
import type { LibraryItem } from "@/convex/library";
import type { MeetingSummary } from "@/convex/meetings";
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

export function clearKeptLibrary() {
  clearKept(FILES);
  clearKept(MEETINGS);
}
