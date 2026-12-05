/**
 * Where a chat in the list stands, as the dashboard shows it: an icon and a short word, readable without
 * hovering, never a bare coloured dot. Working (a spinner and how long), Needs you (amber), Failed (red),
 * Done (a green check until the chat is opened); an idle chat that has been read shows nothing. The row draws
 * it with T3 Code's status (src/t3/features/threads/thread-list-v2-items.tsx).
 */
import { useEffect, useState } from "react";
import type { CachedChat } from "./cache";
import type { ChatListItem } from "./contract";

export type ChatState =
  | { kind: "working"; since: number }
  | { kind: "needs-you" }
  | { kind: "failed"; word: "Failed" | "Not sent" }
  | { kind: "done" };

export function chatState(chat: ChatListItem | CachedChat, unsent: boolean): ChatState | null {
  if (unsent) return { kind: "failed", word: "Not sent" };
  if (!("status" in chat)) return chat.unseen ? { kind: "done" } : null;
  switch (chat.status) {
    case "needs-approval": return { kind: "needs-you" };
    // An agent knows when it started; a chat's reply started with the message that asked for it.
    case "running": return { kind: "working", since: chat.agent?.startedAt ?? chat.lastMessageAt };
    case "error": return { kind: "failed", word: "Failed" };
    case "idle": return chat.unseen ? { kind: "done" } : null;
  }
}

/** "now", "4m", "2h", "3d". */
export function elapsed(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** The words a screen reader says for it. */
export function stateWords(state: ChatState | null, now: number): string | null {
  if (!state) return null;
  switch (state.kind) {
    case "working": { const time = elapsed(now - state.since); return time === "now" ? "Working" : `Working for ${time.replace(/m$/, " minutes").replace(/h$/, " hours").replace(/d$/, " days")}`; }
    case "needs-you": return "Needs you";
    case "failed": return state.word;
    case "done": return "Done, new reply";
  }
}

/** Now, again every 30 seconds while `ticking` (a chat is working); the timer goes with the screen. */
export function useClock(ticking: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

/** What the row shows for it: "Working · 4m", "Needs you", "Failed", "Not sent", "Done" (src/t3's ThreadRowStatus draws it). */
export function stateLabel(state: ChatState, now: number): string {
  switch (state.kind) {
    case "working": { const time = elapsed(now - state.since); return time === "now" ? "Working" : `Working · ${time}`; }
    case "needs-you": return "Needs you";
    case "failed": return state.word;
    case "done": return "Done";
  }
}
