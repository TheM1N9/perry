/**
 * Where a chat in the list stands, status first in T3 Code's order: Approval (with what Perry wants, "Perry wants to
 * run a command"), Question, Working (a spinner and how long, "Working · 1:24", ticking each second by Perry's
 * clock), Failed, Not sent, New reply (until the chat is opened); an idle chat that has been read shows nothing. An icon and a short word, readable without hovering, never
 * a bare coloured dot. The row draws it with T3 Code's status (src/t3/features/threads/thread-list-v2-items.tsx).
 */
import { useEffect, useState } from "react";
import { serverNow } from "~/perry/clock";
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

/** A running time in words: "8 seconds", "1 minute", "1 hour 5 minutes". */
function timeWords(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (seconds < 60) return unit(seconds, "second");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return unit(minutes, "minute");
  return minutes % 60 ? `${unit(Math.floor(minutes / 60), "hour")} ${unit(minutes % 60, "minute")}` : unit(Math.floor(minutes / 60), "hour");
}

/** The words a screen reader says for it. */
export function stateWords(state: ChatState | null, now: number): string | null {
  if (!state) return null;
  switch (state.kind) {
    case "approval": return state.line ? `Approval, ${state.line}` : "Approval";
    case "question": return "Question";
    case "working": return `Working for ${timeWords(now - state.since)}`;
    case "failed": return state.word;
    case "done": return "New reply";
  }
}

/** Now by Perry's clock, again every 30 seconds while `ticking` (a chat is working); the timer goes with the screen. */
export function useClock(ticking: boolean): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (!ticking) return;
    setNow(serverNow());
    const timer = setInterval(() => setNow(serverNow()), 30_000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

/** What the row shows for it: "Approval", "Question", "Working" (the row ticks its time on after it), "Failed", "Not sent", "New reply" (src/t3's ThreadRowStatus draws it). */
export function stateLabel(state: ChatState): string {
  switch (state.kind) {
    case "approval": return "Approval";
    case "question": return "Question";
    case "working": return "Working";
    case "failed": return state.word;
    case "done": return "New reply";
  }
}
