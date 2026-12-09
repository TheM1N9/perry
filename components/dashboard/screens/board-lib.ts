"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { BoardHolder, BoardStatus, BoardThread, BoardView, BoardWaiting, ThreadView } from "@/convex/board";
import { ENGINE_LABELS } from "@/convex/lib/engines";

/*
 * What the Board's screens share: the address that holds what is shown, where a card leads, how a piece of work
 * stands, and the few words that say who does it and how long ago it changed.
 */

// --- How work stands ----------------------------------------------------------------------------------------------

export const COLUMNS: Array<{ status: BoardStatus; label: string; short?: string; hint: string }> = [
  { status: "waiting", label: "Needs you", hint: "Questions and approvals" },
  { status: "review", label: "Ready for review", short: "Review", hint: "Results to accept or send back" },
  { status: "working", label: "Working", hint: "Running work, active goals and watches" },
  { status: "queued", label: "Queued", hint: "Ready to start" },
  { status: "blocked", label: "Held up", hint: "Waiting on other work, a reset or a computer" },
  { status: "failed", label: "Failed", hint: "Something went wrong" },
  { status: "done", label: "Done", hint: "Finished, stopped or cancelled" },
];
export const STATUS_LABEL = Object.fromEntries(COLUMNS.map((column) => [column.status, column.label])) as Record<BoardStatus, string>;

/** How a thread stands on the board: one with something waiting on the owner needs them, whatever its last turn did. */
export const standing = (thread: BoardThread, waiting?: BoardWaiting): BoardStatus => waiting ? "waiting" : thread.status;
/** Ongoing rather than at work: a watch or a goal is always on, so it counts as open only in its own channel. */
export const ongoing = (thread: BoardThread) => thread.kind === "watch" || thread.kind === "goal";
const savedTask = (thread: BoardThread) => thread.kind === "task" && thread.label === "Tracked";
/** Work running right now, which the toolbar's chip counts. */
export const isLive = (thread: BoardThread) => thread.status === "working" && !ongoing(thread);

export const TABS = ["open", "needs you", "review", "updates", "live", "working", "queued", "waiting", "done", "failed", "all"] as const;
export type Tab = (typeof TABS)[number];
export const TAB_STATUS: Partial<Record<Tab, BoardStatus>> = { "needs you": "waiting", review: "review", working: "working", queued: "queued", waiting: "blocked", done: "done", failed: "failed" };
export const TAB_LABEL: Record<Tab, string> = { all: "All work", open: "Active work", live: "Working now", "needs you": "Needs you", review: "Ready for review", updates: "Updates", working: "Working", queued: "Queued", waiting: "Held up", done: "Done", failed: "Failed" };
/** Open work can progress or needs a decision; saved plans and finished work are in their own columns. */
const isOpen = (status: BoardStatus, thread: BoardThread, channel?: string) => status !== "done" && status !== "failed" && (status === "waiting" || !savedTask(thread)) && (!ongoing(thread) || channel === (thread.kind === "watch" ? "watches" : "goals"));
export const inTab = (status: BoardStatus, thread: BoardThread, tab: Tab, channel?: string) =>
  tab === "all" || tab === "updates" || (tab === "open" ? isOpen(status, thread, channel) : tab === "live" ? status === "working" && isLive(thread) : status === TAB_STATUS[tab]);

// --- Where work comes from ----------------------------------------------------------------------------------------

export type Channel = { id: string; name: string; group: "Source" | "Projects"; has: (thread: BoardThread) => boolean };
export const KIND_CHANNELS: Channel[] = [
  { id: "chats", name: "Chats", group: "Source", has: (thread) => thread.kind === "chat" },
  { id: "tasks", name: "Tasks", group: "Source", has: (thread) => thread.kind === "task" },
  { id: "jobs", name: "Schedules", group: "Source", has: (thread) => thread.kind === "job" },
  { id: "heartbeat", name: "Heartbeat", group: "Source", has: (thread) => thread.kind === "heartbeat" },
  { id: "watches", name: "Page watches", group: "Source", has: (thread) => thread.kind === "watch" },
  { id: "goals", name: "Goals", group: "Source", has: (thread) => thread.kind === "goal" },
  // Perry's own upkeep (its schedules and its own ideas): off the rest of the board, here and behind the toolbar's Upkeep.
  { id: "health", name: "Perry's upkeep", group: "Source", has: (thread) => Boolean(thread.system) },
];
export const KIND: Record<BoardThread["kind"], string> = { chat: "Chat", task: "Task", job: "Schedule", heartbeat: "Heartbeat", watch: "Page watch", goal: "Goal", agent: "Agent" };
export const projectName = (thread: BoardThread, projects: BoardView["projects"]) => thread.projectId ? projects.find((item) => item.id === thread.projectId)?.name : undefined;

export const searchText = (query: string | null, text: string) => {
  if (!query?.trim()) return true;
  const lower = text.toLocaleLowerCase();
  return query.trim().toLocaleLowerCase().split(/\s+/).every((word) => lower.includes(word));
};
export const matchesSearch = (thread: BoardThread, query: string | null, projects: BoardView["projects"]) => !query?.trim() || searchText(query,
  [thread.title, thread.ask, thread.now, thread.label, KIND[thread.kind], thread.holder?.engine, thread.holder?.model, thread.holder?.machine, projectName(thread, projects)].filter(Boolean).join(" "));
/** Whether a thread passes the computer filter: what holds it now, or held it last. */
export const onComputer = (thread: BoardThread, computer: string | null) => !computer || thread.holder?.machine === computer;

// --- Words --------------------------------------------------------------------------------------------------------

/** "now", "4m", "2h", "3d". */
export function short(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  return minutes < 1 ? "now" : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}
/** "4 minutes", "2 hours", "3 days". */
export function longAge(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / 60_000));
  const [count, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 1440 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / 1440), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}
/** A schedule's next run, rounded: "4h". */
export function ahead(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(ms / 3_600_000);
  return hours < 24 ? `${hours}h` : `${Math.round(ms / 86_400_000)}d`;
}
/** A computer's name as its owner says it: "studio-mac.local" is "studio mac". */
export const computerName = (machine: string) => machine.replace(/\.local$/, "").replace(/-/g, " ");
export const agentName = (holder?: BoardHolder) => holder?.engine ? ENGINE_LABELS[holder.engine] ?? holder.engine : undefined;
/** Who did it: "Grok on studio mac", or just "Grok" where there is one computer and naming it says nothing. */
export const actor = (holder?: BoardHolder, solo = false) => {
  const machine = solo || !holder?.machine ? "" : ` on ${computerName(holder.machine)}`;
  return `${agentName(holder) ?? "Perry"}${machine}`;
};
export const firstLine = (text: string) => text.split("\n").find((line) => line.trim())?.trim() ?? "";
/** A long reason's first whole sentence, where it is one worth reading by itself; the rest is in the opened item. */
export function firstSentence(text: string): string {
  if (text.length <= 90) return text;
  const end = /[.!?](?=\s+["“(]?[A-Z0-9])/.exec(text);
  return end && end.index >= 15 ? text.slice(0, end.index + 1) : text;
}
/** Waiting on the owner this long, its age turns amber. */
export const LONG_WAIT_MS = 3 * 86_400_000;

// --- The address --------------------------------------------------------------------------------------------------

export type Group = "status" | "project" | "agent";
export type Sort = "priority" | "updated" | "oldest";
export type Place = {
  view: "tasks" | "activity"; layout: "kanban" | "list"; group: Group; sort: Sort; channel: string | null; tab: Tab;
  /** The item open on its own page; `look` is the one in the quick look beside the cards. */
  thread: string | null; look: string | null; computer: string | null; q: string | null;
};
const DEFAULTS: Partial<Place> = { view: "tasks", layout: "kanban", group: "status", sort: "priority", tab: "all" };
const oneOf = <T extends string>(value: string | null, values: readonly T[], fallback: T) => values.includes(value as T) ? value as T : fallback;

/**
 * What the Board shows, held in its address. Moves within the Board go through the browser's own history (Next keeps
 * useSearchParams in step), so they are instant: opening an item adds an entry for Back, everything else replaces.
 */
export function useAddress() {
  const params = useSearchParams()!;
  const pathname = usePathname()!;
  return useMemo(() => {
    const place: Place = {
      view: oneOf(params.get("view"), ["tasks", "activity"], "tasks"),
      layout: oneOf(params.get("layout"), ["kanban", "list"], "kanban"),
      group: oneOf(params.get("group"), ["status", "project", "agent"], "status"),
      sort: oneOf(params.get("sort"), ["priority", "updated", "oldest"], "priority"),
      channel: params.get("channel"), tab: oneOf(params.get("tab"), TABS, "all"),
      thread: params.get("thread"), look: params.get("look"), computer: params.get("computer"), q: params.get("q"),
    };
    const href = (next: Partial<Place>) => {
      const query = new URLSearchParams(params);
      for (const [name, value] of Object.entries(next)) {
        if (value && value !== DEFAULTS[name as keyof Place]) query.set(name, value);
        else query.delete(name);
      }
      const search = query.toString();
      return search ? `${pathname}?${search}` : pathname;
    };
    return {
      ...place, href,
      go: (next: Partial<Place>, push = false) => window.history[push ? "pushState" : "replaceState"](null, "", href(next)),
    };
  }, [params, pathname]);
}
export type Address = ReturnType<typeof useAddress>;

/**
 * The page a card leads to. Work an agent does in a chat of its own opens that chat, where its question is answered
 * too (task-bar.tsx); what is not a chat (a plan, a goal, a schedule, a watch) opens as an item on the Board.
 */
export function chatOf(thread: BoardThread, waiting?: BoardWaiting): string | undefined {
  if (waiting?.id.startsWith("native-question:")) return waiting.href;
  return thread.chatId && (thread.kind === "chat" || thread.kind === "task" || thread.kind === "agent") ? `/chat/${thread.chatId}` : undefined;
}

const LOOSE = new WeakMap<BoardWaiting, BoardThread>();
/** A request whose chat has no thread on the board, as a card of its own; the same object for the same request. */
export function looseThread(item: BoardWaiting): BoardThread {
  let thread = LOOSE.get(item);
  if (!thread) LOOSE.set(item, thread = { id: item.id, kind: "chat", title: item.where ?? (firstLine(item.text) || "Request in a chat"), ask: item.text, status: "waiting", label: "Needs you", startedAt: item.at, updatedAt: item.at, href: item.href });
  return thread;
}

/** A task's own question, as the Board lists it, where only its thread is read: its chat, or a question put off for later. */
export function questionOf({ thread, task, copies = [] }: ThreadView): BoardWaiting | undefined {
  return task?.status === "blocked" && task.question && thread.need ? {
    id: thread.id, kind: "question", text: task.question, href: thread.href, at: thread.updatedAt, need: thread.need, also: [{ id: task._id, ...(task.decision ? { version: task.decision.version } : {}) }, ...copies],
  } : undefined;
}

// --- What changed since the owner last looked --------------------------------------------------------------------

const SEEN = "perry.board.seen";
type Seen = { since: number; at: Record<string, number> };

/** Which threads changed since last opened, kept in this browser and only for threads and requests still on the board. */
export function useSeen(threads: BoardThread[] | undefined, waiting?: BoardWaiting[]) {
  const [seen, setSeen] = useState<Seen | null>(null);
  useEffect(() => {
    let stored: Seen | null = null;
    try { stored = JSON.parse(window.localStorage.getItem(SEEN) ?? "null") as Seen | null; } catch { /* blocked storage or bad JSON: start fresh below */ }
    setSeen(stored && typeof stored.since === "number" && stored.at && typeof stored.at === "object" ? stored : { since: Date.now(), at: {} });
  }, []);
  // Storage can be full or blocked; the marks then last for this visit.
  useEffect(() => {
    if (!seen) return;
    try { window.localStorage.setItem(SEEN, JSON.stringify(seen)); } catch { /* the marks last for this visit */ }
  }, [seen]);
  const ready = seen !== null;
  const ids = useMemo(() => new Set([...threads ?? [], ...waiting ?? []].map((item) => item.id)), [threads, waiting]);
  const mark = useCallback((thread: BoardThread) => {
    if (!ready) return;
    setSeen((current) => {
      if (!current || (current.at[thread.id] ?? current.since) >= thread.updatedAt) return current;
      // Pruned only once the Board has loaded: an item opened by its link can be marked before that.
      const at = ids.size ? Object.fromEntries(Object.entries(current.at).filter(([id]) => ids.has(id))) : { ...current.at };
      at[thread.id] = thread.updatedAt;
      const next = { since: current.since, at };
      // Written now as well: a card that opens a chat leaves this page before the effect above runs.
      try { window.localStorage.setItem(SEEN, JSON.stringify(next)); } catch { /* the marks last for this visit */ }
      return next;
    });
  }, [ids, ready]);
  const unseen = useCallback((thread: BoardThread) => Boolean(seen && thread.updatedAt > (seen.at[thread.id] ?? seen.since)), [seen]);
  return { unseen, mark };
}

const FOLD = "perry.board.done-open";
/** Done stays folded until opened, and remembers it in this browser; a blocked storage keeps it for the visit. */
export function useDoneFold(): [boolean, (open: boolean) => void] {
  // Read at once, so coming back to a card in Done finds it drawn. Nothing it changes is drawn before the Board's data is here.
  const [open, setOpen] = useState(() => {
    try { return typeof window !== "undefined" && window.localStorage.getItem(FOLD) === "1"; } catch { return false; }
  });
  return [open, useCallback((next: boolean) => {
    setOpen(next);
    try { window.localStorage.setItem(FOLD, next ? "1" : "0"); } catch { /* storage blocked: kept for this visit */ }
  }, [])];
}
/** Done in the last few days shows when Done is opened; the rest is behind Show older. */
export const RECENT_DONE_MS = 3 * 86_400_000;
