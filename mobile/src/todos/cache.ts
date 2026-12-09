/**
 * The to-do list as last seen, kept on the phone, so the tab paints at once and a cold start without a connection
 * still shows it, read only, as the chat list and the Board do (src/chats/cache.ts, src/board/cache.ts). Kept for the
 * server it came from; unpairing clears it.
 */
import type { Board } from "@/convex/todos";
import { clearKept, readKept, writeKept } from "~/chats/kept";

const NAME = "todos";

export async function readCachedTodos(serverId: string): Promise<Board | null> {
  const saved = await readKept<{ serverId?: string; board?: Board }>(NAME);
  const board = saved?.serverId === serverId ? saved.board : undefined;
  return board && Array.isArray(board.open) && Array.isArray(board.doneToday) ? board : null;
}

export function writeCachedTodos(serverId: string, board: Board) {
  writeKept(NAME, { serverId, board });
}

export function clearCachedTodos() {
  clearKept(NAME);
}
