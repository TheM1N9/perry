/**
 * The Board's lanes, as the desktop's Board names them (components/dashboard/screens/board.tsx): what needs you,
 * what is working, what is up next, what was done today and what failed. Read from board.get (the threads and what
 * waits on the owner), approvals.pending (each approval in full) and pause.status (schedules missed while paused).
 *
 * Each piece of work is listed once: a thread something waits on is the waiting item in Needs you, a sub-agent is
 * part of its parent, and Perry's own upkeep, page watches and goals stay on the computer's Board.
 */
import type { PendingApproval } from "@/convex/approvals";
import type { BoardThread, BoardView } from "@/convex/board";
import type { PauseView } from "@/convex/pause";

/** What a row needs of a thread: the rest of it stays on the server, so the kept copy stays small. */
export type Work = Pick<BoardThread, "id" | "kind" | "title" | "status" | "label" | "startedAt" | "updatedAt" | "finishedAt" | "now" | "nextAt" | "inLine" | "chatId" | "holder"> & {
  fix?: { reason: string };
};

export type Need =
  | { kind: "approval"; id: string; approval: PendingApproval }
  /** A reply's question: answered in its chat, where it docks. */
  | { kind: "chat-question"; id: string; questionId: string; chatId: string; where?: string; question: string; at: number }
  /** A blocked task's question: answered in a sheet over the Board. */
  | { kind: "task-question"; id: string; taskId: string; where: string; question: string; at: number; count?: number }
  /** A result saved for the owner to accept or ask changes to. */
  | { kind: "review"; id: string; work: Work };

export type Missed = PauseView["missed"][number];
export type Next = { kind: "missed"; id: string; missed: Missed } | { kind: "work"; id: string; work: Work };

export type Lanes = { needs: Need[]; working: Work[]; next: Next[]; done: Work[]; failed: Work[] };

export const NO_LANES: Lanes = { needs: [], working: [], next: [], done: [], failed: [] };

/** Held up, but on its way rather than at work: these wait in Up next. */
const WAITS = new Set(["Waiting on tasks", "Waiting for reset", "Snoozed", "Blocked", "Waiting for an engine"]);

const slim = (thread: BoardThread): Work => ({
  id: thread.id, kind: thread.kind, title: thread.title, status: thread.status, label: thread.label,
  startedAt: thread.startedAt, updatedAt: thread.updatedAt,
  ...(thread.finishedAt !== undefined ? { finishedAt: thread.finishedAt } : {}),
  ...(thread.now ? { now: thread.now.slice(0, 200) } : {}),
  ...(thread.nextAt !== undefined ? { nextAt: thread.nextAt } : {}),
  ...(thread.inLine !== undefined ? { inLine: thread.inLine } : {}),
  ...(thread.chatId ? { chatId: thread.chatId } : {}),
  ...(thread.holder ? { holder: thread.holder } : {}),
  ...(thread.fix ? { fix: { reason: thread.fix.reason.slice(0, 300) } } : {}),
});

/** Midnight today on this phone's calendar, by Perry's clock. */
export function startOfToday(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

export function lanesOf(board: BoardView, approvals: PendingApproval[], pause: PauseView | undefined, now: number): Lanes {
  const lanes: Lanes = { needs: [], working: [], next: [], done: [], failed: [] };
  for (const approval of [...approvals].sort((a, b) => a.createdAt - b.createdAt)) lanes.needs.push({ kind: "approval", id: `approval:${approval.id}`, approval });
  for (const item of [...board.waiting].sort((a, b) => a.at - b.at)) {
    if (item.kind !== "question") continue;
    if (item.id.startsWith("native-question:")) {
      const chatId = /^\/chat\/([\w-]+)/.exec(item.href)?.[1];
      if (chatId) lanes.needs.push({ kind: "chat-question", id: item.id, questionId: item.id.slice("native-question:".length), chatId, ...(item.where ? { where: item.where } : {}), question: item.need.question, at: item.at });
    } else if (item.id.startsWith("question:")) {
      lanes.needs.push({ kind: "task-question", id: item.id, taskId: item.id.slice("question:".length), where: item.where ?? "A task", question: item.need.question, at: item.at, ...(item.count && item.count > 1 ? { count: item.count } : {}) });
    }
  }
  const today = startOfToday(now);
  const listed = (thread: BoardThread) => !thread.system && !thread.parent && thread.kind !== "watch" && thread.kind !== "goal" && thread.label !== "Tracked";
  for (const thread of board.threads) {
    if (!listed(thread)) continue;
    const work = slim(thread);
    if (thread.status === "waiting") continue;
    if (thread.status === "review") lanes.needs.push({ kind: "review", id: thread.id, work });
    else if (thread.status === "failed") lanes.failed.push(work);
    else if (thread.status === "working" || (thread.status === "blocked" && !WAITS.has(thread.label))) lanes.working.push(work);
    else if (thread.status === "queued" || thread.status === "blocked" || thread.nextAt !== undefined) lanes.next.push({ kind: "work", id: thread.id, work });
    else if (thread.status === "done" && (thread.finishedAt ?? thread.updatedAt) >= today) lanes.done.push(work);
  }
  // Up next: a task's place in line first, then by when each schedule runs.
  lanes.next.sort((a, b) => order(a) - order(b));
  // Missed while paused, to run or let go: listed once Perry is back, as the computer lists them.
  if (pause && !pause.paused) lanes.next.unshift(...pause.missed.map((missed): Next => ({ kind: "missed", id: `missed:${missed.id}`, missed })));
  lanes.done.sort((a, b) => (b.finishedAt ?? b.updatedAt) - (a.finishedAt ?? a.updatedAt));
  return lanes;
}

const order = (item: Next) => item.kind === "missed" ? 0 : item.work.inLine !== undefined ? item.work.inLine : item.work.nextAt ?? Number.MAX_SAFE_INTEGER;

/** How many things need the owner: the tab's badge counts the same (count.ts). */
export const needsCount = (lanes: Lanes) => lanes.needs.length;
