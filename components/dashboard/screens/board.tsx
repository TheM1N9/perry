"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { CalendarClockIcon, ChevronRightIcon, Columns3Icon, EllipsisIcon, FolderIcon, HeartPulseIcon, ListFilterIcon, ListIcon, SearchIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { useConnection, useConvex, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { BoardEvent, BoardStatus, BoardThread, BoardView, BoardWaiting } from "@/convex/board";
import { plainReason } from "@/convex/lib/plain";
import { groupUpdates, type UpdateGroup } from "@/convex/lib/updates";
import { News, useNews } from "../news";
import { errorText, tickText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { ActionButton } from "../common";
import { useChatEvent, useStableRecords } from "../chat/render-isolation";
import { BoardPause } from "../pause";
import { BoardColumnsSkeleton } from "../screen-skeletons";
import { holdWithUndo, toastPlace, undoLatest, useRemoving } from "../undo-remove";
import { ChannelActions, ChannelOptions, MarkUpdateRead, noticeThread, type Notice } from "./board-actions";
import { boxKey, reminders, useAnswers, useCarryOut, type Answer, type HeldAnswer } from "./board-answers";
import { CardClock, DeckContext, Who, whoName, WorkCard, WorkRow, type CardProps, type Deck, type Dragging } from "./board-card";
import { ItemPage, QuickLook, UpdateLook, updateId } from "./board-item";
import {
  chatOf, COLUMNS, computerName, firstLine, inTab, isLive, KIND_CHANNELS, looseThread, matchesSearch, onComputer, ongoing, projectName, RECENT_DONE_MS, searchText, short, standing, STATUS_LABEL, TAB_LABEL, TAB_STATUS,
  useAddress, useDoneFold, useSeen, type Address, type Channel, type Group, type Sort, type Tab,
} from "./board-lib";
import { StatusRing } from "./board-status";

/*
 * Everything Perry works on, by how it stands. The address holds what is shown (board-lib.ts); a card is one piece of
 * work (board-card.tsx), answered where it is (board-answers.tsx); opening one goes to its chat, or, for what has no
 * chat, to its page here (board-item.tsx). Cards are memoised and their data keeps its identity between updates, so
 * an update redraws only the cards it changed.
 */

/** Cards a column draws at a time, and rows a list's section does; the rest are a click away. */
const WeeklyUpdates = dynamic(() => import("./weekly-updates"));
const PAGE = { kanban: 20, list: 60 };
const ACTIVITY = 60;
const NO_THREADS: BoardThread[] = [];
const NO_WAITING: BoardWaiting[] = [];
const idOf = (item: { id: string }) => item.id;

// --- The work shown -----------------------------------------------------------------------------------------------

/** One card: a thread no other started, with what waits on the owner on it or on one of its agents. */
type Item = { thread: BoardThread; status: BoardStatus; waiting?: BoardWaiting; asker?: string; agents?: BoardThread[]; agentsWaiting?: string; loose?: true };

function itemsOf(threads: BoardThread[], waiting: BoardWaiting[]): Item[] {
  const ids = new Set(threads.map(idOf));
  const waitingFor = new Map(waiting.flatMap((item) => item.thread ? [[item.thread, item] as const] : []));
  const agentsOf = new Map<string, BoardThread[]>();
  for (const thread of threads) if (thread.parent) agentsOf.set(thread.parent, [...(agentsOf.get(thread.parent) ?? []), thread]);
  for (const list of agentsOf.values()) list.sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || a.startedAt - b.startedAt);
  return [
    ...waiting.filter((item) => !item.thread || !ids.has(item.thread)).map((item): Item => ({ thread: looseThread(item), status: "waiting", waiting: item, loose: true })),
    ...threads.filter((thread) => !thread.parent).map((thread): Item => {
      const agents = agentsOf.get(thread.id);
      const asking = agents?.filter((agent) => waitingFor.has(agent.id)) ?? [];
      const own = waitingFor.get(thread.id);
      const request = own ?? (asking.length ? waitingFor.get(asking[0].id) : undefined);
      return { thread, status: standing(thread, request), waiting: request, ...(!own && asking.length ? { asker: asking[0].title } : {}), agents, agentsWaiting: asking.map(idOf).join(" ") };
    }),
  ];
}

const PRIORITY: Record<BoardStatus, number> = { waiting: 0, review: 1, working: 2, blocked: 3, queued: 4, failed: 5, done: 6 };
const sorter = (sort: Sort) => (a: Item, b: Item) => sort === "updated" ? b.thread.updatedAt - a.thread.updatedAt : sort === "oldest" ? a.thread.startedAt - b.thread.startedAt
  : PRIORITY[a.status] - PRIORITY[b.status] || (a.thread.inLine ?? Number.MAX_SAFE_INTEGER) - (b.thread.inLine ?? Number.MAX_SAFE_INTEGER);

/** What an item looked like when it was answered: it stays out of sight until Perry says something new about it. */
const signature = (thread: BoardThread, waiting?: BoardWaiting) => [thread.status, thread.updatedAt, waiting?.id, waiting?.also?.[0]?.version].join("|");

/** Where the Board was left for an item or a chat, so coming back lands on the same card. One place, replaced each time and used once. */
let left: { at: string; card: string; scroll: Record<string, [number, number]>; shown: Record<string, number> } | null = null;
const placeKey = (place: Address) => [place.channel, place.tab, place.computer, place.q, place.layout, place.group, place.sort].join("|");

const cardNode = (id: string | null | undefined) => id ? document.querySelector<HTMLElement>(`[data-board] :is([data-card="${CSS.escape(id)}"], [data-row="${CSS.escape(id)}"]):not([inert])`) : null;
const linkIn = (node: Element | null | undefined) => node?.querySelector<HTMLAnchorElement>("[data-card-link]");
function focusCard(id: string | null | undefined) {
  const node = cardNode(id);
  linkIn(node)?.focus({ preventScroll: true });
  node?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
const idIn = (node: Element | null | undefined) => (node as HTMLElement | null | undefined)?.dataset.card ?? (node as HTMLElement | null | undefined)?.dataset.row;
/** The card after this one in its column, else the one before: where to go once it has been answered. */
function neighbour(id: string): string | undefined {
  const node = cardNode(id);
  const list = [...node?.parentElement?.querySelectorAll(":scope > :is([data-card], [data-row]):not([inert])") ?? []];
  const at = list.indexOf(node!);
  return idIn(list[at + 1] ?? list[at - 1]);
}

const STEPS: Record<string, "down" | "up" | "left" | "right"> = { j: "down", ArrowDown: "down", k: "up", ArrowUp: "up", h: "left", ArrowLeft: "left", l: "right", ArrowRight: "right" };
/** The card a step away: down and up its column, left and right to the next one over at the same height. */
function stepFrom(current: Element | null, step: "down" | "up" | "left" | "right"): HTMLAnchorElement | undefined {
  const columns = [...document.querySelectorAll("[data-board] :is([data-kanban-column], [data-list])")].map((column) => [...column.querySelectorAll<HTMLAnchorElement>("li:not([inert]) [data-card-link]")]).filter((links) => links.length);
  const link = linkIn(current);
  const col = columns.findIndex((links) => link && links.includes(link));
  if (col < 0) return columns[0]?.[0];
  const row = columns[col].indexOf(link!);
  if (step === "down" || step === "up") return columns[col][Math.max(0, Math.min(columns[col].length - 1, row + (step === "down" ? 1 : -1)))];
  const over = columns[Math.max(0, Math.min(columns.length - 1, col + (step === "left" ? -1 : 1)))];
  return over[Math.min(row, over.length - 1)];
}

// --- The Board ----------------------------------------------------------------------------------------------------

export function Board() {
  const { dashboardKey } = useSession();
  const board = useQuery(api.board.get, { key: dashboardKey });
  const inbox = useQuery(api.dashboard.getInbox, { key: dashboardKey });
  const place = useAddress();
  const client = useConvex();
  const threads = useStableRecords(board?.threads ?? NO_THREADS, idOf);
  const waiting = useStableRecords(board?.waiting ?? NO_WAITING, idOf);
  const { unseen, mark } = useSeen(board?.threads, board?.waiting);
  const { answersOf, later } = useAnswers();
  const carryOut = useCarryOut();
  const removing = useRemoving();
  const root = useRef<HTMLDivElement>(null);

  const projects = useStableRecords(board?.projects ?? [] as BoardView["projects"], idOf);
  const channels = useMemo(() => [...KIND_CHANNELS, ...projects.map((project): Channel => ({ id: `project:${project.id}`, name: project.name, group: "Projects", has: (thread) => thread.projectId === project.id }))], [projects]);
  const channel = channels.find((item) => item.id === place.channel);
  const inHealth = channel?.id === "health";
  const inHeartbeat = channel?.id === "heartbeat";
  const updatesView = place.view === "tasks" && place.tab === "updates";
  const onWork = place.view === "tasks" && !updatesView;

  const all = useMemo(() => itemsOf(threads, waiting), [threads, waiting]);
  // Perry's own upkeep is off the owner's work, behind the toolbar's Upkeep; what it asks them to decide stays here.
  const scoped = useMemo(() => all.filter((item) => inHealth ? item.thread.system : !item.thread.system || inHeartbeat && item.thread.kind === "heartbeat" || item.status === "waiting" || item.status === "review"), [all, inHealth, inHeartbeat]);
  const { tab, computer, q, sort } = place;
  const items = useMemo(() => {
    const passes = (thread: BoardThread, status: BoardStatus) => inTab(status, thread, tab, channel?.id) && onComputer(thread, computer) && matchesSearch(thread, q, projects);
    return scoped.filter((item) => item.loose
      ? !channel && !computer && (tab === "all" || tab === "updates" || tab === "open" || tab === "needs you") && searchText(q, `${item.waiting!.text} ${item.waiting!.where ?? ""}`)
      : (!channel || channel.has(item.thread)) && (passes(item.thread, item.status) || item.agents?.some((agent) => passes(agent, agent.status)))).sort(sorter(sort));
  }, [scoped, channel, tab, computer, q, sort, projects]);
  const filtered = Boolean(q?.trim() || channel || computer || tab !== "all" && tab !== "updates");

  // Answered just now: folded away until Perry's next word on it, a few seconds at most.
  const [answered, setAnswered] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!Object.keys(answered).length) return;
    const timer = window.setTimeout(() => setAnswered({}), 8_000);
    return () => window.clearTimeout(timer);
  }, [answered]);
  const isGone = (item: Item) => removing.has(item.thread.id) || answered[item.thread.id] === signature(item.thread, item.waiting);

  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [writing, setWriting] = useState<{ id: string; answer: string } | null>(null);
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const [finding, setFinding] = useState(false);
  const [keys, setKeys] = useState(false);
  const [weekly, setWeekly] = useState(false);
  const filterKey = [place.channel, tab, computer, q].join("|");
  useEffect(() => { setToggled({}); setSelected(new Set()); setWriting(null); }, [filterKey, place.view]);
  // A card that leaves the board mid-drag (the work moved on its own) never gets its dragend: the page's ends it.
  useEffect(() => {
    if (!dragging) return;
    const end = () => setDragging(null);
    window.addEventListener("dragend", end);
    window.addEventListener("drop", end);
    return () => { window.removeEventListener("dragend", end); window.removeEventListener("drop", end); };
  }, [dragging]);

  const expanded = (item: Item) => toggled[item.thread.id] ?? Boolean(item.agents?.some((agent) => agent.status === "working" && place.layout === "kanban" || filtered && Boolean(q?.trim()) && matchesSearch(agent, q, projects)));
  // With what the Board shows, so coming back from it lands there.
  const itemHref = (thread: string) => place.href({ thread, look: null });
  const hrefOf = (item: Item) => item.loose && item.waiting!.kind === "question" ? item.waiting!.href : chatOf(item.thread, item.waiting) ?? itemHref(item.thread.id);
  const solo = (board?.machines.length ?? 0) <= 1;
  const update = place.look?.startsWith("update:") ? place.look : place.thread?.startsWith("update:") ? place.thread : null;
  const page = update ? null : place.thread;
  const look = update || page ? null : place.look;
  /** The agents a search finds come first: a card shows its first few. */
  const found = (agents: BoardThread[]) => { const hits = agents.filter((agent) => matchesSearch(agent, q, projects)); return [...hits, ...agents.filter((agent) => !hits.includes(agent))]; };
  const propsOf = (item: Item): CardProps => ({
    thread: item.thread, waiting: item.waiting, asker: item.asker, agents: item.agents && q?.trim() ? found(item.agents) : item.agents, agentsWaiting: item.agentsWaiting, project: projectName(item.thread, projects), href: hrefOf(item), solo,
    gone: isGone(item) || undefined, selected: selected.has(item.thread.id), looked: look === item.thread.id, writing: writing?.id === item.thread.id ? writing.answer : undefined,
    changed: unseen(item.thread), expanded: item.agents ? expanded(item) : undefined, showStatus: place.group !== "status" || undefined,
  });

  // --- Answering, opening, moving on ---

  // After a pointer's answer the card below slides up under it: its buttons wait until the pointer really moves.
  const unhush = useRef<(() => void) | null>(null);
  useEffect(() => () => unhush.current?.(), []);
  const hush = () => {
    const node = root.current;
    if (!node) return;
    unhush.current?.();
    const from = performance.now();
    let distance = 4;
    const move = (event: PointerEvent) => {
      if (performance.now() - from < 380) return;
      distance -= Math.abs(event.movementX) + Math.abs(event.movementY);
      if (distance <= 0) unhush.current?.();
    };
    node.dataset.calm = "";
    window.addEventListener("pointermove", move);
    unhush.current = () => { window.removeEventListener("pointermove", move); delete node.dataset.calm; unhush.current = null; };
  };
  /** Answered: it leaves the board, and the quick look or the keyboard goes on to the next card. By then the owner may have moved on by themselves. */
  const moveOn = useChatEvent((thread: BoardThread, held: boolean, request: BoardWaiting | undefined, next: string | undefined, keyboard: boolean) => {
    if (!root.current) return;
    if (!held) setAnswered((current) => ({ ...current, [thread.id]: signature(thread, request) }));
    if (place.look === thread.id) place.go({ look: next ?? null });
    setSelected((current) => current.has(thread.id) ? new Set([...current].filter((id) => id !== thread.id)) : current);
    if (!keyboard) return hush();
    const at = document.activeElement;
    if (!at || at === document.body || idIn(at.closest("[data-card], [data-row]")) === thread.id) focusCard(next);
  });
  const press = useChatEvent(async (thread: BoardThread, request: BoardWaiting | undefined, answer: Answer, keyboard: boolean) => {
    if (answer.kind === "write") setWriting({ id: thread.id, answer: boxKey(answer) });
    if (answer.kind === "look") { mark(thread); place.go({ look: thread.id }); }
    if (answer.kind === "write" || answer.kind === "go" || answer.kind === "look") return;
    const next = neighbour(thread.id);
    // Before it goes as well: Perry can move the card before the answer is confirmed.
    if (!keyboard) hush();
    if (await carryOut(thread.id, answer)) moveOn(thread, answer.kind === "hold", request, next, keyboard);
  });
  /** The card after the one being answered, as it was when the answer left: by the time it went through, its own may have gone. */
  const after = useRef<string | undefined>(undefined);
  const sending = useChatEvent((id: string) => { after.current = neighbour(id); });
  const wrote = useChatEvent((thread: BoardThread, request: BoardWaiting | undefined) => {
    moveOn(thread, false, request, after.current, true);
    // A box opened on another card meanwhile stays.
    setWriting((current) => current?.id === thread.id ? null : current);
  });
  const unwrite = useChatEvent((id: string) => { flushSync(() => setWriting(null)); focusCard(id); });
  const toggleSelected = (id: string) => setSelected((current) => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next; });
  const toggleAgents = useChatEvent((id: string) => { const item = all.find((entry) => entry.thread.id === id); if (item) setToggled((current) => ({ ...current, [id]: !expanded(item) })); });

  const [shown, setShown] = useState<Record<string, number>>(() => left?.at === placeKey(place) ? left.shown : {});
  const limitsKey = `${filterKey}|${sort}|${place.group}|${place.layout}`;
  const lastLimits = useRef(limitsKey);
  useEffect(() => { if (lastLimits.current !== limitsKey) { lastLimits.current = limitsKey; setShown({}); } }, [limitsKey]);
  /** The column an item was opened from, and whether opening it added to the history. */
  const opened = useRef<{ home?: BoardStatus; pushed: boolean }>({ pushed: false });
  const leave = useChatEvent((event: ReactMouseEvent, thread: BoardThread) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    mark(thread);
    if (!page) left = { at: placeKey(place), card: thread.id, shown, scroll: Object.fromEntries([...document.querySelectorAll<HTMLElement>("[data-board] [data-scroll]")].map((node) => [node.dataset.scroll!, [node.scrollLeft, node.scrollTop]])) };
  });
  const open = useChatEvent((event: ReactMouseEvent, thread: BoardThread) => {
    // Beside an open item nothing is selected: there it is a new tab, as on any link.
    if (event.metaKey || event.ctrlKey) { if (!page) { event.preventDefault(); toggleSelected(thread.id); } return; }
    if (event.shiftKey || event.altKey) return;
    leave(event, thread);
    const item = all.find((entry) => entry.thread.id === thread.id);
    if (!item || hrefOf(item).startsWith("/chat/")) return;
    event.preventDefault();
    if (!page) opened.current = { home: item.status, pushed: true };
    place.go({ thread: thread.id, look: null }, !page);
  });
  const drag = useChatEvent((move: Dragging | null) => setDragging(move));
  const deck = useMemo((): Deck => ({ answersOf, open, leave, press, sending, wrote, unwrite, toggleAgents, drag }), [answersOf, open, leave, press, sending, wrote, unwrite, toggleAgents, drag]);

  const ready = board !== undefined;
  // Back from an item or a chat: the same scroll, the same card.
  useLayoutEffect(() => {
    if (!page) opened.current = { pushed: false };
    if (!ready || page || !onWork) return;
    const was = left;
    left = null;
    if (was?.at !== placeKey(place)) return;
    for (const node of document.querySelectorAll<HTMLElement>("[data-board] [data-scroll]")) { const at = was.scroll[node.dataset.scroll!]; if (at) [node.scrollLeft, node.scrollTop] = at; }
    if (document.activeElement === document.body) focusCard(was.card);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once each time the cards come back, not as they change
  }, [ready, page, onWork]);

  // --- The item open on its own page ---

  const pageItem = page ? all.find((item) => item.thread.id === page) : undefined;
  if (page && !opened.current.home && pageItem) opened.current.home = pageItem.status;
  // Missing from the Board is what is over (an archived goal, an old task), or a copy of a request it shows once.
  const home = opened.current.home ?? (ready && page && !pageItem && !waiting.some((item) => item.also?.some((copy) => `task:${copy.id}` === page)) ? "done" : "waiting");
  const homeItems = page ? items.filter((item) => item.status === home && !isGone(item)) : [];
  const pageAt = homeItems.findIndex((item) => item.thread.id === page);
  /** Where it was in its column, to go on from once it has left. */
  const stood = useRef<{ id: string; at: number } | null>(null);
  if (page && pageAt >= 0) stood.current = { id: page, at: pageAt };
  /** The next item of that column with a page here; one with a chat opens from its card. */
  const stepItem = (by: 1 | -1) => {
    const gone = stood.current?.id === page ? stood.current.at : by < 0 ? homeItems.length : 0;
    for (let at = pageAt >= 0 ? pageAt : by < 0 ? gone : gone - 1; (at += by) >= 0 && at < homeItems.length;) if (!hrefOf(homeItems[at]).startsWith("/chat/")) return homeItems[at].thread.id;
    return undefined;
  };
  const back = useChatEvent(() => { if (opened.current.pushed) window.history.back(); else place.go({ thread: null }); });
  const ignore = useCallback(() => {}, []);

  const notices = useMemo(() => (inbox ?? []).filter((item): item is Notice => item.kind !== "question"), [inbox]);
  const noticesOf = (id: string) => notices.filter((item) => noticeThread(item) === id);
  // The same news once: deliveries by chat or day, repeated failures once, Perry's own upkeep under health.
  const grouped = useMemo(() => groupUpdates(inbox ?? []), [inbox]);
  const news = useNews();
  const hasNews = Boolean(news.day || news.count);
  const updates = useMemo(() => grouped.updates.filter((group) => {
    const thread = threads.find((item) => item.id === noticeThread(group.items[0]));
    return searchText(q, `${group.title} ${group.text}`) && (!channel || Boolean(thread && channel.has(thread))) && (!computer || Boolean(thread && onComputer(thread, computer)));
  }), [grouped, threads, q, computer, channel]);

  /** Upkeep's news that no failed job already tells. */
  const health = useMemo(() => newsBeside(all.map((item) => item.thread).filter((thread) => thread.system && thread.status === "failed"), grouped.health), [all, grouped]);

  // --- Keys ---

  const closeLook = () => { const id = place.look; place.go({ look: null, ...(update ? { thread: null } : {}) }); focusCard(id); };
  const openSearch = () => { flushSync(() => setFinding(true)); root.current?.querySelector<HTMLInputElement>("[data-board-search] input")?.focus(); };
  const onKey = useChatEvent((event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || target.closest?.("input, textarea, select, [contenteditable=true], [contenteditable='']")) return;
    // A menu or a dialog has the keys to itself.
    if (document.querySelector('[role="menu"], [role="listbox"], [role="alertdialog"], [role="dialog"]:not([data-look])')) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const done = () => event.preventDefault();
    if (key === "z") { if (undoLatest()) done(); return; }
    if (key === "?") { done(); setKeys(true); return; }
    if (page) {
      if (key === "Escape") { done(); back(); }
      const next = key === "j" ? stepItem(1) : key === "k" ? stepItem(-1) : undefined;
      if (next) { done(); place.go({ thread: next }); }
      if (key === "r") { const box = document.querySelector<HTMLTextAreaElement>("[data-composer] :is(textarea, input)"); if (box) { done(); box.focus(); } }
      return;
    }
    if (key === "c") { done(); root.current?.querySelector<HTMLElement>("[data-new]")?.click(); return; }
    if (key === "/") { done(); openSearch(); return; }
    if (key === "Escape") {
      if (place.look || update) { done(); closeLook(); }
      else if (selected.size) { done(); setSelected(new Set()); }
      return;
    }
    if (!onWork) return;
    const focused = target.closest?.("[data-card], [data-row]") ?? cardNode(look);
    const id = idIn(focused);
    const item = id ? all.find((entry) => entry.thread.id === id) : undefined;
    const step = STEPS[event.key.length === 1 ? key : event.key];
    if (step) {
      // Arrows move between cards only from a card, so they still scroll the page and the quick look.
      if (event.key.startsWith("Arrow") && !target.closest?.("[data-card], [data-row]")) return;
      const link = stepFrom(focused, step);
      if (!link) return;
      done();
      link.focus({ preventScroll: true });
      const node = link.closest("[data-card], [data-row]");
      node?.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (look) place.go({ look: idIn(node) ?? null });
      return;
    }
    if (!item) return;
    if (key === " " && (target.matches("[data-card-link]") || target === document.body)) { done(); if (look === item.thread.id) closeLook(); else { mark(item.thread); place.go({ look: item.thread.id }); } }
    if (key === "x") { done(); toggleSelected(item.thread.id); }
    if (key === "r") {
      const box = look ? document.querySelector<HTMLTextAreaElement>("[data-look] [data-composer] :is(textarea, input)") : null;
      const write = answersOf(item.thread, item.waiting, "").find((answer) => answer.kind === "write");
      if (box || write) done();
      if (box) box.focus(); else if (write) setWriting({ id: item.thread.id, answer: boxKey(write) });
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onKey]);

  // --- Several at once ---

  const chosen = items.filter((item) => selected.has(item.thread.id) && !isGone(item));
  const hold = (pick: (item: Item) => HeldAnswer | undefined, message: string, failed: string) => {
    const answers = chosen.map(pick);
    const ids = chosen.map((item) => item.thread.id);
    holdWithUndo(client, { id: `board:${ids.join(",")}`, hides: ids, calls: answers.flatMap((answer) => answer?.calls ?? []), message, failed, ...toastPlace() });
    setSelected(new Set());
  };
  const retryAll = async () => {
    const results = await Promise.allSettled(chosen.map((item) => {
      const retry = answersOf(item.thread, item.waiting, "").find((answer) => answer.id === "retry" || answer.id === "run");
      return retry?.kind === "do" ? retry.act() : Promise.reject(new Error("It can't be retried any more."));
    }));
    const went = chosen.filter((_, index) => results[index].status === "fulfilled");
    setAnswered((current) => ({ ...current, ...Object.fromEntries(went.map((item) => [item.thread.id, signature(item.thread, item.waiting)])) }));
    setSelected((current) => new Set([...current].filter((id) => !went.some((item) => item.thread.id === id))));
    const failed = results.find((result) => result.status === "rejected");
    if (went.length) toast.success(`Trying ${went.length} again.`, toastPlace());
    if (failed) toast.error(`${results.length - went.length} couldn't be retried: ${errorText(failed.reason)}`, toastPlace());
  };

  // --- What is drawn ---

  // Work running anywhere: what Pause stops.
  const busy = threads.some((thread) => !ongoing(thread) && (thread.status === "working" || thread.status === "queued" || thread.status === "waiting"));
  const liveNow = useMemo(() => all.filter((item) => !item.thread.system && [item.thread, ...item.agents ?? []].some((thread) => inTab(thread === item.thread ? item.status : thread.status, thread, "live"))), [all]);
  const here = items.filter((item) => !isGone(item));
  const clear = () => { setFinding(false); place.go({ channel: null, computer: null, q: null, tab: updatesView ? "updates" : "all" }); };
  const lookItem = look ? all.find((item) => item.thread.id === look) ?? all.find((item) => item.agents?.some((agent) => agent.id === look)) : undefined;
  const requestOf = (item: Item | undefined, id: string) => item?.thread.id === id ? { waiting: item.waiting, asker: item.asker } : { waiting: waiting.find((entry) => entry.thread === id || entry.id === id) };

  if (page) return <div ref={root} className="flex h-svh min-h-0 w-full min-w-0 shrink-0 text-sm leading-5" data-board>
    <CardClock><DeckContext.Provider value={deck}>
      <ItemPage key={page} id={page} loaded={ready} projects={projects} solo={solo} {...requestOf(pageItem, page)} notices={noticesOf(page)} onAnswered={ignore} onSeen={mark} home={home} list={homeItems.map(propsOf)} place={itemHref} back={back}
        step={(by) => { const id = stepItem(by); return id && place.href({ thread: id }); }}
        next={(() => { const next = homeItems[pageAt + 1] ?? (pageAt > 0 ? homeItems[pageAt - 1] : homeItems.find((item) => item.thread.id !== page)); return next && propsOf(next); })()} />
    </DeckContext.Provider></CardClock>
    <ShortcutsDialog open={keys} onClose={() => setKeys(false)} />
  </div>;

  return <div ref={root} className="flex h-svh min-h-0 w-full min-w-0 shrink-0 text-sm leading-5" data-board>
    <main id="content" tabIndex={-1} className="@container relative flex min-w-0 flex-1 flex-col outline-none">
      <header data-desktop-bar="" data-tight={filtered || finding || undefined} className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-1 border-b pl-[calc(0.75rem+var(--desktop-inset-left,0px))] pr-[calc(0.75rem+var(--desktop-inset-right,0px))]">
        <SidebarTrigger className="text-muted-foreground" />
        <h1 className="sr-only top-6">Board</h1>
        <Views place={place} updates={grouped.actionable + news.needsYou} />
        {onWork && liveNow.length > 0 && <Button variant="ghost" size="sm" className="ml-1 text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground" aria-pressed={tab === "live"} data-live-chip={liveNow.length}
          title={liveNow.map((item) => `${whoName(item.thread)}: ${item.thread.title}`).join("\n")} onClick={() => place.go(tab === "live" ? { tab: "all" } : { tab: "live", channel: null, computer: null, q: null })}>
          <span aria-hidden className="flex -space-x-1">{liveNow.slice(0, 3).map((item) => <span key={item.thread.id} className="grid size-4.5 place-items-center rounded-full bg-background"><Who thread={item.thread} className="size-3.25" /></span>)}</span>
          <span className="tabular-nums">{liveNow.length}<span data-w> working</span><span className="sr-only"> now</span></span>
        </Button>}
        <span className="min-w-0 flex-1" />
        <div className="flex h-12 min-w-0 items-center justify-end gap-1 @max-[44rem]:h-10 @max-[44rem]:w-full @max-[44rem]:pb-2" data-tools>
          <Reconnecting />
          {onWork && filtered && <span role="status" className="mr-1 shrink-0 text-xs text-muted-foreground tabular-nums" data-count>{(withDone(place, here) ? here : here.filter((item) => item.status !== "done")).length} of {scoped.length}</span>}
          <Chips place={place} channel={channel} clear={clear} />
          <Search place={place} open={finding || Boolean(q)} onOpen={openSearch} onUse={() => setFinding(true)} onClose={() => { setFinding(false); place.go({ q: null }); }} />
          <FilterMenu place={place} channels={channels} machines={board?.machines ?? []} statuses={onWork} />
          {onWork && <ViewMenu place={place} listOnly={inHealth} onKeys={() => setKeys(true)} />}
          {updatesView && updates.length > 0 && <MarkAllRead notices={updates.flatMap((group) => group.items)} />}
          <ChannelOptions channel={onWork ? channel?.id : undefined} />
          {board && <Upkeep threads={threads} health={health} hrefOf={(thread) => chatOf(thread) ?? itemHref(thread.id)} seeAll={() => place.go({ view: "tasks", channel: "health", tab: "all", q: null, computer: null, look: null })} />}
          <BoardPause active={busy} />
          <Button variant="ghost" size="sm" className="text-muted-foreground" aria-label="Weekly updates" title="Weekly updates" onClick={() => setWeekly(true)}>
            <CalendarClockIcon /><span className="hidden @[62rem]:inline">Weekly updates</span>
          </Button>
          <ChannelActions channel={channel?.id} onCreated={(id) => place.go({ view: "tasks", tab: "all", channel: channel?.id === "tasks" || channel?.group === "Projects" ? channel.id : null, q: null, computer: null, look: `task:${id}` })} />
        </div>
      </header>
      {weekly && <WeeklyUpdates onClose={() => setWeekly(false)} />}
      {!!board?.weeklyReviews && <button type="button" className="flex shrink-0 items-center gap-2 border-b bg-accent/50 px-4 py-2.5 text-left text-sm hover:bg-accent" onClick={() => setWeekly(true)}>
        <CalendarClockIcon className="size-4" />
        <span className="font-medium">{board.weeklyReviews === 1 ? "One weekly draft needs your review" : `${board.weeklyReviews} weekly drafts need your review`}</span>
        <span className="ml-auto inline-flex items-center gap-1">Review<ChevronRightIcon className="size-3.5" /></span>
      </button>}
      <div className="relative flex min-h-0 flex-1 flex-col">
      <CardClock><DeckContext.Provider value={deck}>
        {place.view === "activity" ? <Activity board={board} threads={threads} place={place} channel={channel} onSeen={mark} />
          : updatesView ? <Updates groups={inbox === undefined ? undefined : updates} place={place} open={update} news={hasNews && !place.q && !place.channel && !place.computer} />
          : !board ? <BoardColumnsSkeleton />
          : <WorkView items={items} isGone={isGone} propsOf={propsOf} place={place} projects={projects} filtered={filtered} health={inHealth && !computer && (tab === "all" || tab === "failed") ? health.filter((group) => searchText(q, `${group.title} ${group.text}`)) : []} list={place.layout === "list" || inHealth} openUpdate={update} clear={clear} total={scoped.length}
              shown={shown} showMore={(key, count) => setShown((current) => ({ ...current, [key]: count }))} select={(ids) => setSelected(new Set(ids))}
              dragging={dragging} drop={() => { const move = dragging; setDragging(null); if (move) void press(move.thread, move.waiting, move.answer, false); }} />}
      </DeckContext.Provider></CardClock>
      {update && <UpdateLook key={update} id={update} groups={inbox === undefined ? undefined : [...grouped.updates, ...health, ...grouped.health]} close={closeLook} place={itemHref} />}
      {look && onWork && <QuickLook key={look} id={look} loaded={ready} projects={projects} solo={solo} {...requestOf(lookItem, look)} notices={noticesOf(look)} onSeen={mark} close={closeLook} place={itemHref}
        open={lookItem?.thread.id === look ? hrefOf(lookItem) : itemHref(look)} onOpen={(event) => { if (lookItem?.thread.id === look && !event.metaKey && !event.ctrlKey) open(event, lookItem.thread); }}
        onSending={() => sending(look)} onAnswered={() => { if (lookItem?.thread.id === look) moveOn(lookItem.thread, true, lookItem.waiting, after.current, false); }} />}
      {onWork && chosen.length > 0 && <Batch items={chosen} answersOf={answersOf} later={later} clear={() => setSelected(new Set())} retry={retryAll}
        accept={() => hold((item) => answersOf(item.thread, item.waiting, "").find((answer): answer is HeldAnswer => answer.kind === "hold" && answer.id === "accept"), `Accepted ${chosen.length}.`, "Couldn't accept them all")}
        remind={() => { const tomorrow = reminders().find((item) => item.when === "Tomorrow")!; hold((item) => later(item.waiting)?.remind(tomorrow.until, tomorrow.when), `Perry will ask about ${chosen.length} again tomorrow.`, "Couldn't set every reminder"); }}
        drop={() => hold((item) => later(item.waiting)?.drop, `Dropped ${chosen.length}. Perry won't ask about them again.`, "Couldn't drop them all")} />}
      </div>
    </main>
    <ShortcutsDialog open={keys} onClose={() => setKeys(false)} />
  </div>;
}

// --- The toolbar --------------------------------------------------------------------------------------------------

function Views({ place, updates }: { place: Address; updates: number }) {
  const tab = place.tab === "updates" ? "all" : place.tab;
  const views = [
    { label: "Board", active: place.view === "tasks" && place.tab !== "updates", href: place.href({ view: "tasks", tab, thread: null, look: null }) },
    { label: "Updates", active: place.view === "tasks" && place.tab === "updates", href: place.href({ view: "tasks", tab: "updates", thread: null, look: null }) },
    { label: "Activity", active: place.view === "activity", href: place.href({ view: "activity", tab, thread: null, look: null }) },
  ];
  return <nav aria-label="Board views" className="ml-1 flex h-12 shrink-0 items-center gap-0.5">
    {views.map(({ label, active, href }) => <Link key={label} href={href} scroll={false} aria-current={active ? "page" : undefined}
      className={cn("flex h-7 items-center gap-1.5 rounded-lg px-2.25 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11", active ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")}>
      {label}{label === "Updates" && updates > 0 && <span className="text-xs text-muted-foreground tabular-nums" title={`${updates} need a look`}>{updates}</span>}
    </Link>)}
  </nav>;
}

/** Said only when it matters: while the page is cut off from Perry. */
function Reconnecting() {
  const connection = useConnection();
  return <span role="status" data-live={connection} className={cn("shrink-0 text-xs text-muted-foreground", connection === "disconnected" && "mr-1")}>{connection === "disconnected" ? "Reconnecting" : ""}</span>;
}

function Chips({ place, channel, clear }: { place: Address; channel?: Channel; clear: () => void }) {
  const chips = [
    place.view === "tasks" && place.tab !== "all" && place.tab !== "updates" && { key: "tab", name: TAB_LABEL[place.tab], off: { tab: "all" as Tab } },
    channel && { key: "channel", name: channel.name, off: { channel: null } },
    place.computer && { key: "computer", name: computerName(place.computer), off: { computer: null } },
  ].filter((chip) => !!chip);
  const chip = (key: string, name: string, label: string, act: () => void, className?: string) => <span key={key} className={cn("flex h-6 min-w-0 items-center rounded-md bg-accent pl-2 text-xs font-medium", className)} data-chip>
    <span className="max-w-36 truncate">{name}</span>
    <button type="button" aria-label={label} title={label} onMouseDown={(event) => event.preventDefault() /* an empty search would close, and move this from under the pointer */} onClick={act} className="grid h-6 w-5.5 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"><XIcon className="size-3" /></button>
  </span>;
  return <>
    {chips.length > 1 && chip("all", `${chips.length} filters`, "Clear filters", clear, "@min-[76rem]:hidden")}
    {chips.map(({ key, name, off }) => chip(key, name, `Clear filter: ${name}`, () => place.go(off), chips.length > 1 ? "@max-[76rem]:hidden" : undefined))}
  </>;
}

function Search({ place, open, onOpen, onUse, onClose }: { place: Address; open: boolean; onOpen: () => void; /** Typed in: it stays open while it is emptied. */ onUse: () => void; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(place.q ?? "");
  // While it is being typed in, the box is ahead of the address.
  useEffect(() => { if (document.activeElement !== input.current || !input.current) setDraft(place.q ?? ""); }, [place.q]);
  if (!open) return <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Search the Board" title="Search (/)" onClick={onOpen} data-search-open><SearchIcon /></Button>;
  return <div className="w-52.5 min-w-28 shrink" data-board-search>
    <InputGroup className="h-7">
      <InputGroupAddon className="pl-2"><SearchIcon aria-hidden className="size-3.5" /></InputGroupAddon>
      <InputGroupInput ref={input} type="search" aria-label="Search board" placeholder="Search your work" value={draft} maxLength={200} className="h-7 text-base md:text-[0.8125rem] [&::-webkit-search-cancel-button]:hidden"
        onFocus={onUse}
        onChange={(event) => { setDraft(event.target.value); place.go({ q: event.target.value || null }); }}
        onBlur={(event) => { if (draft) setDraft(place.q ?? ""); else if (!event.relatedTarget?.closest("[data-board-search]")) onClose(); }}
        onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); onClose(); } }} />
      <InputGroupAddon align="inline-end" className="pr-1"><InputGroupButton aria-label="Clear board search" title="Close search (Esc)" size="icon-xs" onClick={onClose}><XIcon className="size-3" /></InputGroupButton></InputGroupAddon>
    </InputGroup>
  </div>;
}

const MENU_ITEM = "text-[0.8125rem]";
function FilterMenu({ place, channels, machines, statuses }: { place: Address; channels: Channel[]; machines: BoardView["machines"]; statuses: boolean }) {
  const columns = 1 + Number(statuses) + Number(machines.length > 1);
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="text-muted-foreground" aria-label="Filter" title="Filter by source, status or computer" data-filter />}><ListFilterIcon /><span data-w>Filter</span></DropdownMenuTrigger>
    <DropdownMenuContent align="end" className={cn("max-h-[70dvh] w-auto gap-1 overflow-y-auto sm:grid", columns === 3 ? "grid-cols-[repeat(3,10rem)]" : columns === 2 ? "grid-cols-[repeat(2,10rem)]" : "min-w-40")}>
      <DropdownMenuRadioGroup aria-label="Source" value={place.channel ?? ""} onValueChange={(value) => place.go({ channel: value || null })}>
        <DropdownMenuLabel>Source</DropdownMenuLabel>
        <DropdownMenuRadioItem className={MENU_ITEM} value="">All sources</DropdownMenuRadioItem>
        {(["Source", "Projects"] as const).map((group) => [
          group === "Projects" && channels.some((item) => item.group === group) && <div key={group} aria-hidden className="px-2 py-1.5 text-xs font-medium text-muted-foreground" /* a second label would name the whole group */>Projects</div>,
          ...channels.filter((item) => item.group === group).map((item) => <DropdownMenuRadioItem className={MENU_ITEM} key={item.id} value={item.id}><span className="truncate">{item.name}</span></DropdownMenuRadioItem>),
        ])}
      </DropdownMenuRadioGroup>
      {statuses && <DropdownMenuRadioGroup aria-label="Status" value={place.tab} onValueChange={(value) => place.go({ tab: value as Tab })}>
        <DropdownMenuLabel>Status</DropdownMenuLabel>
        {(["all", "open", "needs you", "review", "working", "queued", "waiting", "failed", "done"] as const).map((tab) => <DropdownMenuRadioItem className={MENU_ITEM} key={tab} value={tab}>{TAB_STATUS[tab] && <StatusRing status={TAB_STATUS[tab]} className="size-3" />}{TAB_LABEL[tab]}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>}
      {machines.length > 1 && <DropdownMenuRadioGroup aria-label="Computer" value={place.computer ?? ""} onValueChange={(value) => place.go({ computer: value || null })}>
        <DropdownMenuLabel>Computer</DropdownMenuLabel>
        <DropdownMenuRadioItem className={MENU_ITEM} value="">All computers</DropdownMenuRadioItem>
        {machines.map((machine) => <DropdownMenuRadioItem className={MENU_ITEM} key={machine.name} value={machine.name}><span className="truncate">{computerName(machine.name)}</span></DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

function ViewMenu({ place, listOnly, onKeys }: { place: Address; /** Upkeep is always a list. */ listOnly: boolean; onKeys: () => void }) {
  const item = (value: string, label: string, icon?: ReactNode) => <DropdownMenuRadioItem closeOnClick className={MENU_ITEM} key={value} value={value}>{icon}{label}</DropdownMenuRadioItem>;
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="text-muted-foreground" aria-label="View" title="Layout, grouping and order" data-view-menu />}><SlidersHorizontalIcon /><span data-w>View</span></DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-50">
      {!listOnly && <><DropdownMenuRadioGroup aria-label="Layout" value={place.layout} onValueChange={(value) => place.go({ layout: value as Address["layout"] })}><DropdownMenuLabel>Layout</DropdownMenuLabel>{item("kanban", "Kanban", <Columns3Icon />)}{item("list", "List", <ListIcon />)}</DropdownMenuRadioGroup>
      <DropdownMenuSeparator /></>}
      <DropdownMenuRadioGroup aria-label="Group by" value={place.group} onValueChange={(value) => place.go({ group: value as Group })}><DropdownMenuLabel>Group by</DropdownMenuLabel>{item("status", "Status")}{item("project", "Project")}{item("agent", "Agent")}</DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuRadioGroup aria-label="Order" value={place.sort} onValueChange={(value) => place.go({ sort: value as Sort })}><DropdownMenuLabel>Order</DropdownMenuLabel>{item("priority", "Needs you first")}{item("updated", "Recently updated")}{item("oldest", "Oldest first")}</DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem className={MENU_ITEM} onClick={onKeys}>Keyboard shortcuts</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function MarkAllRead({ notices }: { notices: Notice[] }) {
  const { dashboardKey } = useSession();
  const dismiss = useMutation(api.dashboard.dismissInbox);
  return <ActionButton variant="ghost" size="sm" className="text-muted-foreground" data-read-all success="Updates marked read. History is kept."
    action={() => dismiss({ key: dashboardKey, items: notices.map(({ kind, id, at, revision }) => ({ kind, id, at, revision })) })}>Mark all read</ActionButton>;
}

/** Upkeep's news that no failed job beside it already tells, once per kind: several days' of the same are one, marked read together. */
function newsBeside(failed: BoardThread[], health: UpdateGroup[]): UpdateGroup[] {
  const told = new Set(failed.flatMap((thread) => [thread.title, thread.agentTitle ?? thread.title]).map((title) => title.toLowerCase()));
  const news = new Map<string, UpdateGroup>();
  for (const group of health) {
    const title = group.title.toLowerCase();
    const same = news.get(title);
    if (!told.has(title)) news.set(title, same ? { ...same, count: same.count + group.count, items: [...same.items, ...group.items] } : group);
  }
  return [...news.values()];
}

/** How Perry's own upkeep is doing: a quiet heart when all is well, a count and what to do about it when not. */
function Upkeep({ threads, health, hrefOf, seeAll }: { threads: BoardThread[]; health: UpdateGroup[]; hrefOf: (thread: BoardThread) => string; seeAll: () => void }) {
  const { dashboardKey } = useSession();
  const runNow = useMutation(api.jobs.runNow);
  const [open, setOpen] = useState(false);
  const own = threads.filter((thread) => thread.system && !thread.parent);
  if (!own.length && !health.length) return null;
  // Each job once, however many of its runs failed; then the server's own scheduler, once per kind of problem.
  const failed = own.filter((thread) => thread.status === "failed").sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((thread, index, list) => list.findIndex((other) => other.title.toLowerCase() === thread.title.toLowerCase()) === index);
  const problems = failed.length + health.length;
  const label = problems ? `Perry's upkeep: ${problems} ${problems === 1 ? "needs" : "need"} a look` : "Perry's upkeep: all running fine";
  const row = (key: string, title: string, line?: string, action?: ReactNode) => <li key={key} className="flex items-center gap-2 px-2 py-1.5"><span className="min-w-0 flex-1"><span className="block truncate font-medium">{title}</span>{line && <span className="line-clamp-2 text-xs text-muted-foreground">{line}</span>}</span>{action}</li>;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger render={<Button variant="ghost" size={problems ? "sm" : "icon-sm"} className="text-muted-foreground" aria-label={label} title={label} data-health={problems} />}>
      <HeartPulseIcon className={cn(problems > 0 && "text-warning")} />{problems > 0 && <><span data-w>Upkeep</span><span className="text-warning tabular-nums">{problems}</span></>}
    </PopoverTrigger>
    <PopoverContent align="end" aria-label="Perry's upkeep" className="w-80 gap-0 p-1 text-[0.8125rem]">
      <p className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">Perry's upkeep: the routine work that keeps Perry running</p>
      {problems ? <ul className="max-h-80 overflow-y-auto">
        {failed.slice(0, 20).map((thread) => row(thread.id, thread.title, thread.fix?.reason, thread.fix?.action === "run" ? <ActionButton variant="outline" size="xs" action={() => runNow({ key: dashboardKey, id: thread.id.slice(thread.id.indexOf(":") + 1) as Id<"jobs"> })} success={`Running “${thread.title}” again.`}>Run again</ActionButton>
          : <Button variant="outline" size="xs" nativeButton={false} render={<Link href={hrefOf(thread)} />}>Open</Button>))}
        {health.slice(0, 20).map((group) => row(group.key, group.title, plainReason(group.text) ?? firstLine(group.text), <MarkUpdateRead notices={group.items} size="xs" />))}
      </ul> : <p className="px-2 pt-1 pb-2.5 text-muted-foreground">All running fine.</p>}
      <Button variant="ghost" size="sm" className="justify-start border-t-border px-2 text-[0.8125rem] font-normal" onClick={() => { setOpen(false); seeAll(); }}>See all upkeep</Button>
    </PopoverContent>
  </Popover>;
}

// --- Kanban and list ----------------------------------------------------------------------------------------------

type Section = { key: string; label: string; status?: BoardStatus; icon?: ReactNode; items: Item[]; count: number };

/** By project or agent, the board is about what is going on: finished work stays out unless it was asked for, or is all there is. */
const withDone = (place: Address, here: Item[]) => place.group === "status" || ["jobs", "heartbeat", "health"].includes(place.channel ?? "") /* a schedule between runs reads as done */ || place.tab !== "all" || Boolean(place.q?.trim()) || here.every((item) => item.status === "done");

function sectionsOf(items: Item[], group: Group, projects: BoardView["projects"], isGone: (item: Item) => boolean, done: boolean): Section[] {
  const section = (key: string, label: string, list: Item[], rest: Partial<Section>): Section => ({ key, label, items: list, count: list.filter((item) => !isGone(item)).length, ...rest });
  if (group === "status") return COLUMNS.map(({ status, label }) => section(status, label, items.filter((item) => item.status === status), { status }));
  const groups = new Map<string, { name: string; list: Item[] }>();
  for (const item of items) {
    if (item.status === "done" && !done) continue;
    const name = group === "project" ? projectName(item.thread, projects) ?? "" : item.thread.holder?.engine || item.thread.kind === "task" ? whoName(item.thread) : "";
    // Two projects can have the same name.
    const key = !name ? "none" : group === "project" ? item.thread.projectId! : name;
    const entry = groups.get(key);
    if (entry) entry.list.push(item); else groups.set(key, { name, list: [item] });
  }
  return [...groups].sort(([, a], [, b]) => Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name)).map(([key, { name, list }]) => section(key, name || (group === "project" ? "No project" : "No agent"), list, {
    icon: !name ? undefined : group === "project" ? <FolderIcon aria-hidden className="size-3.5 text-muted-foreground" /> : <Who thread={list[0].thread} />,
  }));
}

function WorkView({ items, isGone, propsOf, place, projects, filtered, health, list, openUpdate, clear, total, shown, showMore, select, dragging, drop }: {
  items: Item[]; isGone: (item: Item) => boolean; propsOf: (item: Item) => CardProps; place: Address; projects: BoardView["projects"]; filtered: boolean; health: UpdateGroup[]; list: boolean; openUpdate: string | null; clear: () => void; total: number;
  shown: Record<string, number>; showMore: (key: string, count: number) => void; select: (ids: string[]) => void; dragging: Dragging | null; drop: () => void;
}) {
  const [doneOpen, setDoneOpen] = useDoneFold();
  const here = items.filter((item) => !isGone(item));
  // Done is folded until asked for, or until it is where everything that matches is.
  const doneForced = place.tab === "done" || place.tab === "live" || filtered && here.length > 0 && here.every((item) => item.status === "done");
  const doneShown = doneOpen || doneForced;
  const sections = sectionsOf(items, place.group, projects, isGone, withDone(place, here));
  if (!here.length && !health.length && !items.length || !sections.some((section) => section.items.length) && !health.length) return <Empty place={place} filtered={filtered} clear={clear} total={total} />;
  const now = Date.now();
  const listed = (section: Section) => {
    const done = section.status === "done";
    const recent = done && !filtered && !shown.older ? section.items.filter((item) => now - (item.thread.finishedAt ?? item.thread.updatedAt) < RECENT_DONE_MS) : section.items;
    const limit = shown[section.key] ?? PAGE[list ? "list" : "kanban"];
    return { cards: recent.slice(0, limit), more: recent.length - limit, older: section.items.length - recent.length, limit };
  };
  const moreButtons = (section: Section, { more, older, limit }: ReturnType<typeof listed>) => <>
    {more > 0 && <MoreButton label={`Show more ${section.label}`} onClick={() => showMore(section.key, limit + PAGE[list ? "list" : "kanban"])}>Show {Math.min(more, PAGE[list ? "list" : "kanban"])} more</MoreButton>}
    {more <= 0 && older > 0 && <MoreButton label={`Show ${older} older`} onClick={() => showMore("older", 1)} data-show-older>Show {older} older</MoreButton>}
  </>;

  if (list) return <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-1.5 pb-6" data-thin data-scroll="list">
    {health.length > 0 && <ul aria-label="Upkeep updates" className="mb-2">{health.map((group) => <UpdateRow key={group.key} group={group} place={place} open={group.items.some((item) => updateId(item) === openUpdate)} />)}</ul>}
    <div data-list>{sections.filter((section) => section.items.length).map((section) => {
      const done = section.status === "done";
      const unfolded = !done || doneShown;
      const rows = unfolded ? listed(section) : undefined;
      const heading = <>{section.status ? <StatusRing status={section.status} /> : section.icon}<h2 className="truncate">{section.label}</h2><span className="font-medium text-muted-foreground tabular-nums" {...(done ? { "data-done-count": "" } : { "data-column-count": "" })}>{section.count}</span></>;
      const bar = "sticky top-0 z-11 flex h-8.5 w-full items-center gap-2 rounded-lg bg-sidebar px-2.5 text-left text-[0.8125rem] font-semibold";
      return <section key={section.key} aria-label={section.label} className="mb-2" data-section={section.key} {...(done ? { "data-done-section": "", "data-open": unfolded || undefined } : {})}>
        {done && !doneForced ? <button type="button" aria-expanded={unfolded} onClick={() => setDoneOpen(!doneOpen)} data-done-toggle className={cn(bar, "outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11")}>{heading}<ChevronRightIcon aria-hidden className={cn("ml-auto size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none", unfolded && "rotate-90")} /></button> : <div className={bar}>{heading}</div>}
        {rows && <><ul aria-label={`${section.label} work`} data-rows>{rows.cards.map((item) => <WorkRow key={item.thread.id} {...propsOf(item)} />)}</ul>{moreButtons(section, rows)}</>}
      </section>;
    })}</div>
  </div>;

  const byStatus = place.group === "status";
  const open = sections.filter((section) => section.items.length && (section.status !== "done" || doneShown));
  // Empty columns and a folded Done stack up at the end, so the ones that hold work fit on the screen.
  const foldedAway = byStatus ? sections.filter((section) => !open.includes(section) && (!filtered || section.items.length)) : [];
  // A filter leaves empty columns out; the one a dragged card can go to comes up over the rest, so nothing moves under the pointer.
  const target = dragging && byStatus ? sections.find((section) => section.status === dragging.to && !open.includes(section) && !foldedAway.includes(section)) : undefined;
  const folded = target ? [...foldedAway, target] : foldedAway;
  const dropProps = (status?: BoardStatus) => !dragging ? {} : dragging.to !== status ? { "data-drop": "no" } : {
    "data-drop": "yes",
    onDragOver: (event: ReactDragEvent) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; },
    onDrop: (event: ReactDragEvent) => { event.preventDefault(); drop(); },
  };
  const FOLD = "flex h-9.5 w-full shrink-0 items-center gap-1.75 rounded-xl px-2.5 text-left text-[0.8125rem] pointer-coarse:h-11";
  return <div className="flex min-h-0 flex-1 gap-2 overflow-x-auto overflow-y-hidden overscroll-contain px-3 pt-2.5 pb-3 @max-[40rem]:snap-x @max-[40rem]:snap-mandatory @max-[40rem]:scroll-px-3" data-kanban data-thin data-scroll="board" role="region" aria-label="Kanban board" aria-keyshortcuts="J K H L Space">
    {open.map((section) => {
      const cards = listed(section);
      return <section key={section.key} aria-label={section.label} data-kanban-column={section.key} data-open={section.status === "done" || undefined} {...dropProps(section.status)}
        className="group/column relative flex max-w-82.5 min-w-60 flex-1 basis-0 flex-col rounded-xl @max-[40rem]:min-w-[84%] @max-[40rem]:snap-start">
        <header className="flex h-9.5 shrink-0 items-center gap-1.75 pr-1.5 pl-3 text-[0.8125rem] font-semibold" data-column-heading>
          {section.status ? <StatusRing status={section.status} /> : section.icon}<h2 className="truncate" title={COLUMNS.find((column) => column.status === section.status)?.hint}>{section.label}</h2>
          <span className="font-medium text-muted-foreground tabular-nums" {...(section.status === "done" ? { "data-done-count": "" } : { "data-column-count": "" })}>{section.count}</span>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={`${section.label} options`} title={`${section.label} options`} className="ml-auto text-muted-foreground opacity-0 group-hover/column:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100" />}><EllipsisIcon className="size-3.5!" /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuGroup>
                <DropdownMenuItem className={MENU_ITEM} onClick={() => select(section.items.filter((item) => !isGone(item)).map((item) => item.thread.id))}>Select all {section.count}</DropdownMenuItem>
                {section.status === "done" && !doneForced && <DropdownMenuItem className={MENU_ITEM} onClick={() => setDoneOpen(false)} data-done-fold>Fold Done</DropdownMenuItem>}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-0.5 pb-2 pl-1.5" data-thin data-scroll={`column:${section.key}`}>
          <ul aria-label={`${section.label} work`}>{cards.cards.map((item) => <WorkCard key={item.thread.id} {...propsOf(item)} />)}</ul>
          {moreButtons(section, cards)}
        </div>
      </section>;
    })}
    {folded.length > 0 && <div className={cn("flex w-28 shrink-0 flex-col gap-1", dragging && "sticky right-0 z-11 bg-background", target && !foldedAway.length && "-mr-30 self-start rounded-xl")} data-folded>
      {folded.map((section) => {
        const inner = <><StatusRing status={section.status!} /><span className="truncate">{COLUMNS.find((column) => column.status === section.status)?.short ?? section.label}</span><span className="ml-auto font-medium text-muted-foreground tabular-nums" {...(section.status === "done" ? { "data-done-count": "" } : { "data-column-count": "" })}>{section.count}</span></>;
        return section.status === "done" && section.items.length
          ? <button key={section.key} type="button" aria-expanded={false} title="Open Done" onClick={() => setDoneOpen(true)} data-kanban-column="done" data-done-toggle {...dropProps("done")} className={cn(FOLD, "font-semibold outline-none hover:bg-accent! focus-visible:ring-2 focus-visible:ring-ring")}>{inner}</button>
          : <div key={section.key} title={`${section.label}: nothing here`} data-kanban-column={section.key} {...dropProps(section.status)} className={cn(FOLD, "font-medium text-muted-foreground")}>{inner}</div>;
      })}
    </div>}
  </div>;
}

function MoreButton({ label, children, ...props }: { label: string; onClick: () => void; children: ReactNode } & Record<`data-${string}`, unknown>) {
  return <button type="button" aria-label={label} {...props} className="h-7.5 w-full rounded-lg text-center text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11">{children}</button>;
}

function Empty({ place, filtered, clear, total }: { place: Address; filtered: boolean; clear: () => void; total: number }) {
  const searching = Boolean(place.q?.trim());
  return <div className="m-auto max-w-xs p-6 text-center text-muted-foreground" data-empty>
    <p className="mb-1 font-semibold text-foreground">{searching ? "No matching work" : place.tab === "needs you" ? "Nothing needs your decision" : place.tab === "live" ? "Nothing is running" : filtered ? "No work in this view" : "Nothing here yet"}</p>
    <p>{searching ? "Try a different search, or clear your filters." : filtered ? "Change your filters to see the rest of your work." : "Give Perry a task, and its progress and result show here."}</p>
    {filtered && total > 0 && <Button variant="outline" size="sm" className="mt-3" onClick={clear}>Clear filters</Button>}
  </div>;
}

// --- Several at once ----------------------------------------------------------------------------------------------

/** What fits every selected card. Saying yes or allowing something is always one at a time. */
function Batch({ items, answersOf, later, accept, retry, remind, drop, clear }: {
  items: Item[]; answersOf: Deck["answersOf"]; later: ReturnType<typeof useAnswers>["later"]; accept: () => void; retry: () => Promise<void>; remind: () => void; drop: () => void; clear: () => void;
}) {
  const has = (...ids: string[]) => items.every((item) => answersOf(item.thread, item.waiting, "").some((answer) => ids.includes(answer.id)));
  const actions = [
    has("accept") && <Button key="accept" size="sm" onClick={accept} data-batch="accept">Accept all</Button>,
    has("retry", "run") && <ActionButton key="retry" size="sm" variant="outline" action={retry} data-batch="retry">Retry all</ActionButton>,
    items.every((item) => later(item.waiting)) && [<Button key="remind" size="sm" variant="outline" onClick={remind} data-batch="remind">Remind me tomorrow</Button>, <Button key="drop" size="sm" variant="outline" onClick={drop} data-batch="drop">Drop</Button>],
  ].filter(Boolean);
  return <div role="toolbar" aria-label="Selected work" data-batch-bar className="absolute bottom-4.5 left-1/2 z-30 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-xl border bg-popover py-1.5 pr-1.5 pl-3.5 text-[0.8125rem] shadow-xl motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 motion-safe:duration-150">
    <span className="mr-1 font-medium tabular-nums" role="status">{items.length} selected</span>
    {actions.length ? actions : <span className="text-muted-foreground">Nothing to do for all of these at once</span>}
    <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Clear selection" title="Clear selection (Esc)" onClick={clear}><XIcon /></Button>
  </div>;
}

const KEYS: Array<[string, string]> = [["J K", "Next or previous card"], ["H L", "Column to the left or right"], ["Enter", "Open the card"], ["Space", "Quick look, without leaving the Board"], ["R", "Reply or ask for changes"], ["X", "Select, to act on several at once"], ["/", "Search"], ["C", "New task"], ["Z", "Undo, while Undo shows"], ["Esc", "Close, or back to the Board"]];
function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
    <DialogContent className="sm:max-w-sm" data-shortcuts>
      <DialogHeader><DialogTitle>Keyboard shortcuts</DialogTitle></DialogHeader>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-[0.8125rem]">{KEYS.map(([keys, what]) => <div key={keys} className="contents"><dt className="flex gap-1">{keys.split(" ").map((key) => <Kbd key={key}>{key}</Kbd>)}</dt><dd>{what}</dd></div>)}</dl>
    </DialogContent>
  </Dialog>;
}

// --- Updates and activity -----------------------------------------------------------------------------------------

const SOURCE: Partial<Record<Notice["kind"], string>> = { delivery: "Message", "child-report": "Agent", "task-failed": "Task", "job-error": "Schedule", "job-result": "Schedule", watch: "Page watch" };
const LINE = "relative grid min-h-9.5 items-center gap-x-2.5 rounded-lg px-2.5";
const COVER = "truncate font-medium outline-none after:absolute after:inset-0 after:rounded-lg";
const Ago = ({ at }: { at: number }) => <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()} className="text-right text-xs text-muted-foreground tabular-nums" ref={tickText((now) => short(now - at))} />;

function UpdateRow({ group, place, open }: { group: UpdateGroup; place: Address; open: boolean }) {
  const first = group.items[0];
  const href = place.href({ look: updateId(first), thread: null });
  return <li data-row={updateId(first)} data-update-row={group.key} data-count={group.count} data-actionable={group.actionable || undefined}>
    <div className={cn(LINE, "grid-cols-[0.5rem_minmax(0,1fr)_auto_2.25rem]")} data-surface="row" data-looked={open || undefined}>
      <span>{group.actionable && <span className="block size-1.5 rounded-full bg-warning" title="Needs a look"><span className="sr-only">Needs a look</span></span>}</span>
      <span className="flex min-w-0 items-baseline gap-2.5 @max-[44rem]:flex-col @max-[44rem]:gap-0 @max-[44rem]:py-1.5">
        <Link href={href} scroll={false} data-card-link className={cn(COVER, "max-w-full")} onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); place.go({ look: updateId(first), thread: null }); }}>
          {group.title}{group.count > 1 && <span className="font-normal text-muted-foreground tabular-nums"> · {group.count} times</span>}
        </Link>
        <span className="min-w-15 flex-[1_10_0] truncate text-[0.8125rem] text-muted-foreground @max-[44rem]:w-full @max-[44rem]:flex-none" data-line>{plainReason(group.text) ?? firstLine(group.text)}</span>
      </span>
      <span className="grid items-center justify-items-end" data-row-foot><span className="text-xs text-muted-foreground [grid-area:1/1]" data-meta>{SOURCE[first.kind] ?? "Update"}</span><span className="relative z-10 [grid-area:1/1]" data-quick-actions><MarkUpdateRead notices={group.items} size="xs" /></span></span>
      <Ago at={group.at} />
    </div>
  </li>;
}

function Updates({ groups, place, open, news }: { groups?: UpdateGroup[]; place: Address; open: string | null; /** Perry has news of his own, which comes first; not under a filter, which it doesn't answer. */ news: boolean }) {
  const [limit, setLimit] = useState(PAGE.list);
  if (!groups) return <RowsLoading />;
  if (!groups.length && !news) return <div className="m-auto max-w-xs p-6 text-center text-muted-foreground" data-empty><p className="mb-1 font-semibold text-foreground">{place.q || place.channel || place.computer ? "No matching updates" : "You're up to date"}</p><p>News from schedules, watches and messages shows here.</p></div>;
  return <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-1.5 pb-6" data-thin data-scroll="updates">
    {news && <News className="mx-auto mb-3 max-w-215" />}
    <ul aria-label="Updates" className="mx-auto max-w-215" data-rows>{groups.slice(0, limit).map((group) => <UpdateRow key={group.key} group={group} place={place} open={group.items.some((item) => updateId(item) === open)} />)}</ul>
    {groups.length > limit && <div className="mx-auto max-w-215"><MoreButton label="Show more updates" onClick={() => setLimit(limit + PAGE.list)}>Show {Math.min(PAGE.list, groups.length - limit)} more</MoreButton></div>}
  </div>;
}
const RowsLoading = () => <div className="mx-auto w-full max-w-215 space-y-2 px-3 pt-3" role="status" aria-label="Loading">{[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-8.5" />)}</div>;

const VERB: Record<BoardEvent["verb"], string> = { queued: "lined up", started: "started", posted: "wrote about", asked: "asked about", approval: "asked to go ahead with", finished: "finished", failed: "couldn't finish", stopped: "stopped", fired: "noticed a change on" };

/** The latest thing that happened to each piece of work, newest first. */
function Activity({ board, threads, place, channel, onSeen }: { board?: BoardView; threads: BoardThread[]; place: Address; channel?: Channel; onSeen: (thread: BoardThread) => void }) {
  const byId = useMemo(() => new Map(threads.map((thread) => [thread.id, thread])), [threads]);
  const events = board?.events;
  const { computer, q } = place;
  const entries = useMemo(() => {
    const latest = new Map<string, BoardEvent>();
    for (const event of events ?? []) { const key = event.thread ?? event.id; if ((latest.get(key)?.at ?? -1) < event.at) latest.set(key, event); }
    return [...latest.values()].filter((event) => {
      const thread = event.thread ? byId.get(event.thread) : undefined;
      return (!channel || Boolean(thread && channel.has(thread))) && (!computer || (event.machine ?? thread?.holder?.machine) === computer)
        && searchText(q, [event.text, event.agent?.title, thread?.title, thread?.ask, thread?.now, thread?.holder?.engine, thread?.holder?.model, thread?.holder?.machine].filter(Boolean).join(" "));
    }).sort((a, b) => b.at - a.at).slice(0, ACTIVITY);
  }, [events, byId, channel, computer, q]);
  if (!board) return <RowsLoading />;
  if (!entries.length) return <div className="m-auto max-w-xs p-6 text-center text-muted-foreground" data-empty><p className="font-semibold text-foreground">{q || channel || computer ? "No matching activity" : "Nothing has happened yet"}</p></div>;
  return <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-1.5 pb-6" data-thin data-scroll="activity">
    <ol aria-label="Activity" className="mx-auto max-w-215" data-activity>{entries.map((event) => {
      const thread = event.thread ? byId.get(event.thread) : undefined;
      const href = thread ? chatOf(thread) ?? place.href({ thread: thread.id, look: null }) : event.href;
      const title = thread?.title ?? event.text ?? "Something";
      const said = `${thread && event.verb !== "queued" && event.verb !== "fired" ? whoName(thread) : "Perry"}${event.agent ? event.verb === "started" ? ` started an agent: ${event.agent.title}` : `'s agent ${VERB[event.verb]}: ${event.agent.title}` : ` ${VERB[event.verb]}`}`;
      return <li key={event.id} data-entry={event.thread ?? event.id} data-event={event.verb}><div className={cn(LINE, "grid-cols-[1rem_minmax(0,1fr)_0.875rem_2.25rem]")} data-surface="row">
        <span className="grid size-4 place-items-center">{thread ? <Who thread={thread} /> : <Who thread={{ kind: "task" } as BoardThread} />}</span>
        <span className="flex min-w-0 items-baseline gap-2 @max-[44rem]:flex-col @max-[44rem]:gap-0 @max-[44rem]:py-1.5">
          <span className="max-w-full shrink-0 truncate text-[0.8125rem] text-muted-foreground @min-[44rem]:max-w-72" data-line>{said}</span>
          {href ? <Link href={href} scroll={false} data-card-link onClick={() => { if (thread) onSeen(thread); }} className={cn(COVER, "max-w-full min-w-0")}>{title}</Link> : <span className="truncate font-medium">{title}</span>}
        </span>
        <StatusRing status={thread?.status ?? event.status ?? "waiting"} className="size-3.25" /><span className="sr-only">{STATUS_LABEL[thread?.status ?? event.status ?? "waiting"]}</span><Ago at={event.at} />
      </div></li>;
    })}</ol>
  </div>;
}
