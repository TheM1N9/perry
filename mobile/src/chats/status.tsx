/**
 * Where a chat in the list stands, status first in T3 Code's order: Approval (with what Perry wants, "Perry wants to
 * run a command"), Question, Working (a spinner and how long), Failed, Not sent, New reply (until the chat is
 * opened); an idle chat that has been read shows nothing. An icon and a short word, readable without hovering, never
 * a bare coloured dot. The row draws it with T3 Code's status (src/t3/features/threads/thread-list-v2-items.tsx).
 */
import { useEffect, useState } from "react";
import type { CachedChat } from "./cache";
import type { ChatListItem } from "./contract";

export type ChatState =
  | { kind: "approval"; line?: string }
  | { kind: "question" }
  | { kind: "working"; since: number }
  | { kind: "failed"; word: "Failed" | "Not sent" }
  | { kind: "done" };

/** What waits on the owner, by chat, read once for the whole list: an approval's line, and the chats asking a question. */
export type Waiting = { approvals: ReadonlyMap<string, string>; questions: ReadonlySet<string> };

export function chatState(chat: ChatListItem | CachedChat, unsent: boolean, waiting?: Waiting): ChatState | null {
  const line = waiting?.approvals.get(chat.id);
  if (line !== undefined) return { kind: "approval", line };
  if (waiting?.questions.has(chat.id)) return { kind: "question" };
  const status = "status" in chat ? chat.status : "idle";
  // Perry knows of the approval before the list's own read of it does.
  if (status === "needs-approval") return { kind: "approval" };
  // An agent knows when it started; a chat's reply started with the message that asked for it.
  if (status === "running") {
    const full = chat as ChatListItem;
    return { kind: "working", since: full.workingSince ?? full.agent?.startedAt ?? full.lastMessageAt };
  }
  if (status === "error") return { kind: "failed", word: "Failed" };
  if (unsent) return { kind: "failed", word: "Not sent" };
  return chat.unseen ? { kind: "done" } : null;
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
    case "approval": return state.line ? `Approval, ${state.line}` : "Approval";
    case "question": return "Question";
    case "working": { const time = elapsed(now - state.since); return time === "now" ? "Working" : `Working for ${time.replace(/m$/, " minutes").replace(/h$/, " hours").replace(/d$/, " days")}`; }
    case "failed": return state.word;
    case "done": return "New reply";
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

/** What the row shows for it: "Approval", "Question", "Working · 4m", "Failed", "Not sent", "New reply" (src/t3's ThreadRowStatus draws it). */
export function stateLabel(state: ChatState, now: number): string {
  switch (state.kind) {
    case "approval": return "Approval";
    case "question": return "Question";
    case "working": { const time = elapsed(now - state.since); return time === "now" ? "Working" : `Working · ${time}`; }
    case "failed": return state.word;
    case "done": return "New reply";
  }
}
