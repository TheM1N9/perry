"use client";

import {
  CheckIcon, ChevronDownIcon, ClockIcon, ExternalLinkIcon, ListTodoIcon, MessageCircleIcon, MoonIcon, XIcon,
} from "lucide-react";
import { AnimatePresence, motion, useAnimationControls } from "motion/react";
import { catchError, type ErrorInfo } from "next/error";
import { toast, useSonner } from "sonner";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useConnection, useConvex, useMutation, useOptionalQuery, usePaginatedQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { shownStep, type Pose } from "@/convex/lib/activity";
import { limitWarning } from "@/convex/lib/usage";
import type { Board, TodoView } from "@/convex/todos";
import { errorText, plural, tickText } from "@/lib/format";
import { withoutVisuals } from "@/lib/visual";
import { askTitle, chatName, noticeWords, oneLine } from "@/components/pet/bubble-words";
import { NOTICE_HEADING, noticePath } from "@/lib/notice-actions";
import { KEY_STORAGE, SessionContext, useDashboardKey } from "@/lib/session";
import { cn } from "@/lib/utils";
import { countdown, dueLabel } from "@/lib/when";
import { describe } from "@/convex/lib/shortcuts";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PerryFigure, PerryHead, type PerryFigureHandle, type PerryOutfit, type PerryPose } from "@/components/dashboard/perry-image";
import { useUpdates } from "@/components/dashboard/updates";
import { useUpdateFailure } from "@/components/dashboard/update-run";
import { updateWords } from "@/lib/update-text";
import { usePause } from "@/components/dashboard/pause";
import { useNeedsYouCount } from "@/components/dashboard/needs-you-count";
import { QuickAdd, StreakBadge, TodoRows } from "@/components/todos/todos";
import { PetChat, keepPicture, type PetChatId, type Shot, type TakenShot } from "./chat";
import { Empty } from "./empty";
import { useRecentChats } from "./recent-chats";
import type { OpenNotice as OpenNoticeView } from "@/convex/notices";
import { PetBell, type BellMeeting } from "./bell";
import { PetTip } from "./tip";
import { useVoice, type HotkeyState, type VoiceBridge } from "./voice";
import { onPetStir, stirPet, usePower, type PetPowerState } from "./power";
import { isQuiet } from "@/convex/lib/notices";
import { outfitFor, useCharacter, usePetReducedMotion, useReaction, type LocalVoice, type Reaction } from "./character";
import { useMeetings, type MeetingBridge } from "./meetings";
import { NotesButton } from "./notes-button";
import { PetNotesPage, type NotesAsk } from "./notes-page";
import { applyWords, corrections, readWords, writeWords } from "./voice-words";
import { clockOf } from "@/convex/lib/meetings";

/**
 * Perry on the desktop: the platypus, standing in a corner of the screen on
 * top of everything, and a small Perry a click away: your chats with him,
 * with all he knows; your to-dos; and what is waiting on you, answered right
 * there. He speaks up for what matters now: a computer waiting for your yes,
 * a to-do coming due (at 15 and 10 minutes, then a countdown held for the
 * last five until it is done or pushed back), a reply you have not read (a
 * while, then it is left in his chat), a chat with something new. Talk to
 * him with a hotkey from anywhere, or his mic button; what you say goes into
 * his chat (voice.tsx, pet/voice.js).
 * With nothing going on he naps. He tells the server when the owner
 * is away, and the phone gets the reminders instead (convex/todos.ts).
 *
 * This page is what the pet's window shows (pet/main.js): a transparent,
 * frameless window where only the platypus, his bubble and the list take
 * clicks, and the rest passes through to whatever is underneath. In a plain
 * browser it works too, without those.
 */

/** What the pet's window (pet/preload.cjs) lets this page do. */
type Bridge = VoiceBridge & MeetingBridge & {
  /** Whether the pointer is over something to click; elsewhere clicks pass through. */
  solid: (on: boolean) => void;
  /** Whether there is a bubble or panel to show: the window is the whole of it, or only his body (and the pointer's moves over the clear space round him go nowhere). Absent in a pet window from before. */
  room?: (on: boolean) => void;
  /** The shell asks, while the pointer is in the window and not on something to click, what is under it: where in the window it is. Answered with solid(); with no place, the pointer has gone from him. Absent in a pet window from before. */
  onProbe?: (listener: (x: number | null, y: number | null) => void) => () => void;
  /** Where he goes: his spot, the window's top-left corner with him in its bottom-right one, in screen points. */
  moveTo: (x: number, y: number) => void;
  /** Where he stands in the window, now and each time that changes. Absent in a pet window from before, which keeps him in its corner. */
  onPlace?: (listener: (place: Place) => void) => () => void;
  /** A drag of him starts (with where his body's middle is in the window) and ends; dropped on the circle it shows, he hides. */
  dragStart: (bodyX: number, bodyY: number) => void;
  dragEnd: () => void;
  /** His panel's size, from its free corner: "start", "move" with the size asked for, "end"; "reset" for the size it started at. The window follows, and the place says what came of it. */
  resize?: (phase: "start" | "move" | "end" | "reset", width?: number, height?: number) => void;
  onArmed: (listener: (armed: boolean) => void) => () => void;
  /** Seconds since the last key or mouse input anywhere on this computer. */
  idleSeconds: () => Promise<number>;
  /** What the computer is doing as it bears on him (locked, asleep, battery, heat, the power profile), now and each time it changes (power.ts). Absent in a pet window from before. */
  power?: () => Promise<PetPowerState | null>;
  onPower?: (listener: (state: PetPowerState) => void) => () => void;
  /** The Talk keys' standing, each time holding to talk starts or stops working. Absent in a pet window from before. */
  onHotkeyState?: (listener: (state: HotkeyState) => void) => () => void;
  /** A page of the dashboard (a path), opened unlocked in the browser. */
  openDashboard: (path?: string) => void;
  openInApp?: (path: string) => Promise<boolean>;
  reportRenderError?: () => void;
  /** A note's save, for the window to wait on before it closes (quit, update): registered by note id, the last wins; the returned function takes it back. Absent in a pet window from before. */
  setNotesFlush?: (id: string, flush: () => Promise<unknown>) => () => void;
  /** Showing him the screen (pet/look.js): a picture now, for the owner (`byOwner`) or for Perry; one taken with the Look hotkey; which keys that is on. Absent in a pet window from before. */
  desktopBatch?: boolean;
  desktopSupport?: { control: boolean; namedWindow: boolean };
  desktopPoint?: boolean;
  desktop?: (id: string) => Promise<{ result: string; image?: string } | null>;
  cancelDesktop?: (id: string) => void;
  look?: (byOwner?: boolean) => Promise<TakenShot>;
  onLook?: (listener: (shot: TakenShot) => void) => () => void;
  setLookHotkey?: (accelerator: string) => Promise<HotkeyState>;
};

declare global {
  interface Window { perryPet?: Bridge }
}

/** The owner's idle time, asked for now (the shell knows it; it is not kept), for a report that goes out between changes. */
const withIdle = <T,>(send: (idleSeconds: number) => Promise<T>) => Promise.resolve(window.perryPet?.idleSeconds() ?? 0).catch(() => 0).then(send);

/** Where his body settles when he stands still: the bob, the fidgets and the breathing end (Body). */
const STILL = { y: 0, rotate: 0, scale: 1, scaleY: 1, transition: { duration: 0.25 } };

/** Idle this long and the owner has gone from the computer (convex/lib/petLiveness.ts, PET_ACTIVE_MS). */
const PET_ACTIVE_SECONDS = 120;
/** What a locked screen or a sleeping computer reports as idle: well past the server's away time. */
const LOCKED_IDLE_SECONDS = 600;

/** Nothing going on for this long (nothing to say, his panel shut, no work, no listening), and he naps. */
const NAP_AFTER_MS = 30_000;
/** Heads-ups before a to-do is due, once each; the last five minutes are a countdown held on screen. */
const HEADS_UP_MIN = [15, 10];
const HOLD_MIN = 5;
const HEADS_UP_SHOWS_MS = 12_000;
/** A new version of him is mentioned once, for this long, when he has nothing else to say. */
const UPDATE_SHOWS_MS = 20_000;
/** The newest change he last mentioned, so each new version is mentioned once. */
const UPDATE_STORAGE = "perry.pet.update";
/** An engine near or at its plan's limit is mentioned once per limit and level, for this long; it stays under his name while it lasts. */
const LIMIT_SHOWS_MS = 20_000;
/** A notice from the server (convex/notices.ts) is said once, if it is this new when he sees it, and for this long. Older ones wait on the dashboard and the phone. */
const NOTICE_FRESH_MS = 10 * 60_000;
const NOTICE_SHOWS_MS = 60_000;
/** The limits he last mentioned, so each is mentioned once. */
const LIMIT_STORAGE = "perry.pet.limits";
/** How long a dashboard tab already open has to take a page he opens, before he opens a new tab. */
const TAB_CLAIMS_MS = 1_500;
/** A reply held up goes by itself once it has been up this long, and a little longer for each letter of it. */
const REPLY_SHOWS_MS = 8_000;
const REPLY_MS_PER_LETTER = 60;
/** Whether the owner has talked to him here, and how many times he has offered to show them. */
const TRIED_STORAGE = "perry.pet.voiceTried";
const OFFERS_STORAGE = "perry.pet.voiceOffers";
const MOST_OFFERS = 3;
/** What was jotted on the notes page before listening started, kept on this computer until it goes into the meeting. */
const PAD_STORAGE = "perry.pet.notesPad";
/** A meeting about to start (or just started) is in the bell from this long before. */
const BRIEF_BEFORE_MS = 15 * 60_000;
/** Quiet for an hour: until when he keeps what can wait to himself. */
const QUIET_STORAGE = "perry.pet.quietUntil";
const QUIET_MS = 60 * 60_000;
/** The server out of reach this long is worth saying; less is a blink. */
const OFFLINE_AFTER_MS = 4_000;
/** The least time between two of the same kind of passing remark. What it was about stays in its list. */
const REMARK_EVERY_MS = { news: 30_000, added: 20_000, looked: 30_000 } as const;
/** Work going on in another chat is mentioned for this long; after that, it is in that chat's list. */
const AWAY_SHOWS_MS = 20_000;

export function PetScreen() {
  const client = useConvex();
  const [key, setKey] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    client.clearChatCache();
    // The window's page is see-through; only what he draws shows.
    const backgrounds = [document.documentElement, document.body].map(element => ({ element, color: element.style.getPropertyValue("background-color"), priority: element.style.getPropertyPriority("background-color") }));
    const colorScheme = document.documentElement.style.getPropertyValue("color-scheme");
    const schemePriority = document.documentElement.style.getPropertyPriority("color-scheme");
    for (const { element } of backgrounds) element.style.backgroundColor = "transparent";
    document.documentElement.style.colorScheme = "normal";
    // The pet's window opens with the key in the fragment, as `perry open` does; it is kept and taken out of the address.
    const fromLink = new URLSearchParams(window.location.hash.slice(1)).get("key");
    let unlocked = fromLink;
    try {
      if (fromLink) window.localStorage.setItem(KEY_STORAGE, fromLink);
      else unlocked = window.localStorage.getItem(KEY_STORAGE);
    } catch {
      if (fromLink) toast.info("Unlocked for this tab. Browser storage is unavailable, so the key won't be remembered.");
    } finally {
      if (fromLink) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
    // The change stream takes the key as a header: this window has no dashboard session.
    client.authorize(unlocked ?? undefined, { pet: true });
    setKey(unlocked);
    setReady(true);
    return () => {
      client.authorize();
      client.clearChatCache();
      for (const { element, color, priority } of backgrounds) element.style.setProperty("background-color", color, priority);
      document.documentElement.style.setProperty("color-scheme", colorScheme, schemePriority);
    };
  }, [client]);
  // A picture of the screen is sent as a file, which the media server takes with the key in its cookie, as the dashboard sets it.
  useEffect(() => {
    if (!ready) return;
    document.cookie = key ? `perry_media=${encodeURIComponent(key)}; Path=/api/media; SameSite=Strict; Max-Age=31536000` : "perry_media=; Path=/api/media; SameSite=Strict; Max-Age=0";
  }, [ready, key]);

  const lock = useCallback(() => {
    client.authorize();
    client.clearChatCache();
    try { window.localStorage.removeItem(KEY_STORAGE); }
    catch { toast.error("This tab is locked, but the browser could not remove its remembered key. Clear this site's browser data before sharing it."); }
    setKey(null);
  }, [client]);
  const session = useMemo(() => key ? { dashboardKey: key, lock } : null, [key, lock]);
  useClickThrough();

  if (!ready) return null;
  if (!session) return <LockedOut />;
  return (
    <SessionContext.Provider value={session}>
      <PetErrorBoundary>
        <Pet />
      </PetErrorBoundary>
    </SessionContext.Provider>
  );
}

function LockedOut({ detail = "Pair me from Settings → Perry on Perry's computer, and I'll have the key." }: { detail?: string }) {
  return (
    <Stage bubble={<Bubble title="I'm locked out." detail={detail} />}>
      <Body mood="idle" asleep={false} onClick={() => {}} />
    </Stage>
  );
}

/**
 * A query that fails throws while he renders. His key refused (the dashboard
 * key changed, or this computer was removed from Perry's Settings): he says
 * so, and stays out of the way. For other failures he retries after a short wait.
 */
function PetErrorFallback(_props: object, { error, reset }: ErrorInfo) {
  const message = errorText(error);
  const locked = /dashboard key|DASHBOARD_KEY|removed from Perry|cannot call/i.test(message);
  useEffect(() => {
    if (locked) return;
    window.perryPet?.reportRenderError?.();
    const timer = window.setTimeout(reset, 15_000);
    return () => window.clearTimeout(timer);
  }, [locked, reset]);
  if (locked) return <LockedOut detail={/removed from Perry/i.test(message) ? "Pair this computer again from Settings → Perry." : undefined} />;
  return (
    <Stage bubble={<Bubble title="Perry is reconnecting" detail="Click Perry to try again now." />}>
      <Body mood="idle" asleep={false} onClick={reset} />
    </Stage>
  );
}

const PetErrorBoundary = catchError(PetErrorFallback);

/**
 * Only what is marked data-solid takes the pointer. While the window lets
 * clicks through it hears no moves, so the shell asks (onProbe) a few times a
 * second while the pointer is in it; once it takes the pointer, the moves come
 * by themselves. Either way this tells the shell each time the pointer crosses
 * onto or off something to click.
 */
function useClickThrough() {
  useEffect(() => {
    const bridge = window.perryPet;
    if (!bridge) return;
    let solid = false;
    const say = (over: boolean) => { if (over !== solid) bridge.solid((solid = over)); };
    const move = (event: MouseEvent) => say(Boolean((event.target as Element | null)?.closest?.("[data-solid]")));
    const leave = () => say(false);
    // While the window lets clicks through it hears no moves, so the shell asks what is under the pointer.
    const stopProbe = bridge.onProbe?.((x, y) => {
      // No place: the shell has seen the pointer go from him, and let clicks through again; he is no longer on him either.
      if (x === null || y === null) solid = false;
      else say(Boolean(document.elementFromPoint(x, y)?.closest("[data-solid]")));
    });
    window.addEventListener("mousemove", move);
    document.addEventListener("mouseleave", leave);
    return () => {
      stopProbe?.();
      window.removeEventListener("mousemove", move);
      document.removeEventListener("mouseleave", leave);
    };
  }, []);
}

type Tab = "chat" | "todos";
type Said = { title: string; detail?: string; until: number; onOpen?: () => void; undo?: () => void; ambient?: boolean };
/** The chat the pet last had open, so he picks up where you left off. */
const CHAT_STORAGE = "perry.pet.chat";
const ASKS = { command: "run a command", file: "change files", write: "write a file", browser: "do this in its browser", contact: "talk with someone new", message: "message someone", brain: "tidy Brain", tool: "confirm a tool request", permission: "use additional computer access" } as const;
/** A step that has taken this long shows its time. */
const STEP_TIMER_MS = 5_000;
/** With nothing timed coming up, he looks at the time this often (a date changing, a meeting about to start). */
const IDLE_TICK_MS = 30_000;
/** While he is at work or listening: a step held a moment after it ends, the meeting's own times. */
const BUSY_TICK_MS = 5_000;

/**
 * The time for his page moves on at `at` (the next moment something he shows changes, or a while after the last
 * value at the latest). The timer is set again only when `at` changes, so renders in between (a reply streaming)
 * do not put it off; it goes with him.
 */
function useWakeAt(at: number, setNow: (now: number) => void) {
  useEffect(() => {
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(50, at - Date.now()));
    return () => window.clearTimeout(timer);
  }, [at, setNow]);
}

/** A time that runs ("2:41"), written into its own text each second from the shared clock (tickText): nothing around it renders again. */
function Ticking({ format }: { format: (now: number) => string }) {
  return <span className="nums" ref={tickText(format)} />;
}

function Pet() {
  const key = useDashboardKey();
  // Preferences still work for this mounted pet when the browser refuses persistence.
  const preferences = useMemo(() => {
    const unsaved = new Map<string, string | null>();
    return {
      getItem(name: string) {
        if (unsaved.has(name)) return unsaved.get(name) ?? null;
        try { return window.localStorage.getItem(name); } catch { return null; }
      },
      setItem(name: string, value: string) {
        try { window.localStorage.setItem(name, value); unsaved.delete(name); }
        catch { unsaved.set(name, value); }
      },
      removeItem(name: string) {
        try { window.localStorage.removeItem(name); unsaved.delete(name); }
        catch { unsaved.set(name, null); }
      },
    };
  }, []);
  /**
   * On another of the owner's computers, paired with a key of its own (its prefix,
   * PET_KEY_PREFIX in convex/lib/devices.ts, or DEVICE_KEY_PREFIX for the desktop
   * app's pet), never the dashboard key. The server scopes that key to its kind
   * (server/devices.ts).
   */
  const paired = key.startsWith("pet_") || key.startsWith("dev_");
  const board = useQuery(api.todos.board, { key });
  const approvals = useQuery(api.approvals.pending, { key });
  const needs = useNeedsYouCount();
  const inbox = useQuery(api.dashboard.getInbox, { key });
  const chats = useRecentChats(key);
  const setDone = useMutation(api.todos.setDone);
  const pushBack = useMutation(api.todos.pushBack);
  const presence = useMutation(api.todos.presence);
  const decide = useMutation(api.approvals.decide);
  const setTimezone = useMutation(api.jobs.setTimezone);
  const { view: updates, kind: updateKind, update } = useUpdates();
  const updateFailure = useUpdateFailure();
  // Perry paused (convex/pause.ts): he naps, says so once until the next pause, and resumes with a click.
  const { view: pauseView, setPaused } = usePause("pet");
  const pausedAt = pauseView?.paused?.at;
  const [pauseHidden, setPauseHidden] = useState<number | null>(null);
  // Not a re-render of all of him every second, for days: he renders again at the next moment something he shows
  // changes (useWakeAt, worked out as he renders, below), and running times tick in their own text (Ticking).
  const [now, setNow] = useState(() => Date.now());
  const meeting = useMeetings(key, now, Boolean(pausedAt));
  const connection = useConnection();
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (connection === "connected") { setOffline(false); return; }
    const timer = window.setTimeout(() => setOffline(true), OFFLINE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [connection]);
  const { character, localVoice, localVoiceNow, changeVoice } = useCharacter(key, paired, preferences);
  const name = character?.name ?? "Perry";
  const [quietUntil, setQuietUntil] = useState(0);
  useEffect(() => { setQuietUntil(Number(preferences.getItem(QUIET_STORAGE) ?? 0) || 0); }, [preferences]);
  const quietFor = useCallback((until: number) => {
    setQuietUntil(until);
    preferences.setItem(QUIET_STORAGE, String(until));
  }, [preferences]);
  // Whether to show him how to talk: assumed already shown until this computer says otherwise, so it never flashes up.
  const [offering, setOffering] = useState(false);
  const [teachKeys, setTeachKeys] = useState(false);
  const noteTalked = useMutation(api.pet.heardVoice);
  const listenKeyNow = useRef(meeting.hotkey);
  listenKeyNow.current = meeting.hotkey;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("chat");
  // The bell's list, and the notes page over the tabs: which meeting it shows (the one heard, just ended, or opened from the bell), and what was jotted before listening.
  const [bellOpen, setBellOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [viewId, setViewId] = useState<string | null>(null);
  const [pad, setPadState] = useState("");
  const [readySeen, setReadySeen] = useState<string | null>(null);
  useEffect(() => { setPadState(preferences.getItem(PAD_STORAGE) ?? ""); }, [preferences]);
  const setPad = useCallback((text: string) => {
    setPadState(text);
    if (text) preferences.setItem(PAD_STORAGE, text); else preferences.removeItem(PAD_STORAGE);
  }, [preferences]);
  const [selectedChatId, setChatIdState] = useState<PetChatId>(() => preferences.getItem(CHAT_STORAGE) as PetChatId);
  // A saved selection can belong to a deleted chat or a previous install. getChat answers null for those (an id
  // of another install too), and only a chat it found is shown in the panel. Not the chat
  // list: his chat can be older than its newest page.
  const petChat = useQuery(api.dashboard.getChat, selectedChatId ? { key, id: selectedChatId } : "skip");
  // While it is asked, one in the list (just picked from the menu) is trusted, so the panel does not blink; one
  // older than the list is "choosing" meanwhile, never a new chat (a send then would start one).
  const chatId = selectedChatId && (petChat || (petChat === undefined && chats?.some((chat) => chat.id === selectedChatId))) ? selectedChatId : null;
  const choosing = selectedChatId && petChat === undefined && !chatId ? selectedChatId : null;
  const [draft, setDraft] = useState("");
  const petStream = useQuery(api.turnStreams.getChatStream, chatId ? { key, id: chatId } : "skip");
  // What he is doing, step by step: in his chat, and anywhere else (a job, a message on the phone).
  const activity = useQuery(api.dashboard.getActivity, chatId ? { key, id: chatId } : "skip");
  const elsewhere = useQuery(api.dashboard.getActivity, { key });
  // The newest of his chat's messages, for a reply to hold up when it comes.
  const { results: newest } = usePaginatedQuery(api.dashboard.getChatMessages, chatId ? { key, id: chatId } : "skip", { initialNumItems: 2 });
  const [said, setSaid] = useState<Said | null>(null);
  const [reply, setReply] = useState<{ id: Id<"conversations">; since: number; streamed: string } | null>(null);
  const dropReply = useCallback(() => setReply(null), []);
  /** The reply whose bubble the pointer is on, which holds it up. */
  const [pointerOn, setPointerOn] = useState<string | null>(null);
  const [cheer, setCheer] = useState(0);
  /** The Notetaker's pill at the top of the screen asked something (he looks up at it). */
  const [glance, setGlance] = useState(false);
  const lastBusy = useRef(Date.now());
  const cheerSeen = useRef(0);
  // Touched (a click, a drag), he wakes, and stays up a while after.
  const [awakeUntil, setAwakeUntil] = useState(0);
  const wake = useCallback(() => {
    lastBusy.current = Date.now();
    setAwakeUntil(lastBusy.current + NAP_AFTER_MS);
  }, []);
  const headsUp = useRef(new Map<string, { dueAt: number; steps: Map<number, number> }>());
  const notified = useRef(new Map<string, number>());
  const known = useRef<Set<string> | null>(null);
  const unseen = useRef<Set<string> | null>(null);
  const news = useRef<{ ids: string[]; until: number } | null>(null);
  const writing = useRef<{ since: number; text: string } | null>(null);
  const voice = useVoice(typeof window === "undefined" ? undefined : window.perryPet, (result) => { void heardText(result); },
    { language: meeting.language, microphone: localVoice.microphone, sounds: localVoice.sounds });
  // The Talk and Look hotkeys: the keys Settings has, taken up by his window, which says if another app has them.
  const shortcuts = useQuery(api.dashboard.getShortcuts, { key })?.shortcuts;
  const talkKeys = shortcuts?.talk;
  const lookKeys = shortcuts?.look;
  const [hotkey, setHotkey] = useState<HotkeyState>({ hotkey: null, error: null });
  const hotkeyNow = useRef(hotkey);
  hotkeyNow.current = hotkey;
  const [lookKey, setLookKey] = useState<HotkeyState>({ hotkey: null, error: null });
  const lookKeyNow = useRef(lookKey);
  lookKeyNow.current = lookKey;
  const pasteKeys = shortcuts?.paste;
  const [pasteKey, setPasteKey] = useState<HotkeyState>({ hotkey: null, error: null });
  const pasteKeyNow = useRef(pasteKey);
  pasteKeyNow.current = pasteKey;
  /** What he last wrote down into the box, to learn from if it is corrected before it goes. */
  const wroteDown = useRef("");
  const [learned, setLearned] = useState<{ words: Array<[string, string]> } | null>(null);
  /** The first time he hears the owner: said in his chat too, since the hotkey has it open and bubbles wait behind it. */
  const [firstWords, setFirstWords] = useState(false);
  useEffect(() => {
    if (!firstWords) return;
    const timer = window.setTimeout(() => setFirstWords(false), 8_000);
    return () => window.clearTimeout(timer);
  }, [firstWords]);
  /** A picture of the screen waiting in his chat's box, to check before it goes with the question. */
  const [shot, setShot] = useState<Shot | null>(null);
  const idleNow = useRef(0);
  const [sendSignal, setSendSignal] = useState(0);
  /** Whether what is being said goes as soon as it is written down (the hotkey), or into the box to edit (the mic button). */
  const talkSends = useRef(false);
  const busy = useRef(false);
  busy.current = voice.state !== "idle";

  const say = useCallback((title: string, detail?: string, ms = 3500, onOpen?: () => void, more?: Pick<Said, "undo" | "ambient">) => {
    // Something to tell: he is not standing still for it.
    stirPet();
    setSaid({ title, detail, until: Date.now() + ms, onOpen, ...more });
  }, []);
  const remarked = useRef<Partial<Record<keyof typeof REMARK_EVERY_MS, number>>>({});
  const [awaySeen, setAwaySeen] = useState<{ id: string; since: number } | null>(null);
  /** Whether a passing remark of this kind may be made now; it counts as made if so. */
  const mayRemark = useCallback((kind: keyof typeof REMARK_EVERY_MS) => {
    const at = Date.now();
    if (at - (remarked.current[kind] ?? 0) < REMARK_EVERY_MS[kind]) return false;
    remarked.current[kind] = at;
    return true;
  }, []);
  /** An answer sent without waiting: if it did not go through, he says so rather than leaving it looking done. */
  const attempt = useCallback((sent: Promise<unknown>) => {
    void sent.catch((cause: unknown) => say("That didn't go through", errorText(cause), 6000));
  }, [say]);
  const setChatId = useCallback((id: PetChatId) => {
    setChatIdState(id);
    if (id) preferences.setItem(CHAT_STORAGE, id);
    else preferences.removeItem(CHAT_STORAGE);
  }, [preferences]);
  useEffect(() => {
    if (selectedChatId && petChat === null) setChatId(null);
  }, [selectedChatId, petChat, setChatId]);
  const client = useConvex();
  const opening = useRef<{ timer?: number } | null>(null);
  useEffect(() => () => {
    window.clearTimeout(opening.current?.timer);
    opening.current = null;
  }, [key]);
  /**
   * The desktop app can take the link immediately. Otherwise, in a dashboard tab
   * already open, which takes it (components/dashboard/shell.tsx), or, when
   * none does in a moment, a new one. He claims it himself to open it, so it
   * is one or the other, never both. On another computer, always a new one there:
   * the tabs open elsewhere may be on Perry's computer, across the room.
   */
  const openPath = useCallback((path: string) => {
    window.clearTimeout(opening.current?.timer);
    const pending: { timer?: number } = {};
    opening.current = pending;
    const openNew = () => {
      if (opening.current !== pending) return;
      if (window.perryPet) window.perryPet.openDashboard(path);
      else window.open(path, "_blank");
    };
    if (paired) return openNew();
    void (async () => {
      if (await window.perryPet?.openInApp?.(path) || opening.current !== pending) return;
      const request = await client.mutation(api.pet.askToOpen, { key, path, ifWatching: true }, { waitForQueries: false });
      if (opening.current !== pending) return;
      if (request === null) return openNew();
      pending.timer = window.setTimeout(() => {
        void client.mutation(api.pet.claimOpen, { key, request }, { waitForQueries: false }).then((won) => { if (won) openNew(); }, openNew);
      }, TAB_CLAIMS_MS);
    })().catch(openNew);
  }, [key, paired, client]);
  /** A chat in his panel, maybe with something already typed. */
  const openChat = useCallback((id: PetChatId, text?: string) => {
    setChatId(id);
    if (text !== undefined) setDraft(text);
    // A reply from another chat stays held up until that chat is read.
    setReply((held) => held && held.id === id ? null : held);
    setTab("chat"); setNotesOpen(false); setBellOpen(false);
    setOpen(true);
  }, [setChatId]);
  const reading = open && tab === "chat";

  // A new version of him: said once, for a little while, with the click that updates.
  const [updateNews, setUpdateNews] = useState<number | null>(null);
  useEffect(() => {
    const sha = updateKind === "available" ? updates?.latest?.sha : undefined;
    if (!sha || preferences.getItem(UPDATE_STORAGE) === sha) return;
    preferences.setItem(UPDATE_STORAGE, sha);
    setUpdateNews(Date.now() + UPDATE_SHOWS_MS);
  }, [updateKind, updates?.latest?.sha, preferences]);
  // The engines he works with, near or at their plan's limit: said before a reply fails for it, not after.
  const planLimits = useQuery(api.usage.limits, { key });
  const limits = (planLimits?.engines ?? [])
    .filter((engine) => planLimits!.used.includes(engine.kind))
    .flatMap((engine) => {
      const warning = limitWarning(engine.kind, engine.usage, now);
      return warning ? [{ ...warning, mark: `${engine.kind}:${warning.level}:${warning.title}` }] : [];
    })
    .sort((a, b) => (a.level === "out" ? 0 : 1) - (b.level === "out" ? 0 : 1));
  const limit = limits[0];
  const [limitNews, setLimitNews] = useState<{ mark: string; until: number } | null>(null);
  useEffect(() => {
    if (!limit) return;
    let seen: string[] = [];
    try {
      const saved: unknown = JSON.parse(preferences.getItem(LIMIT_STORAGE) ?? "[]");
      if (Array.isArray(saved)) seen = saved.filter((item): item is string => typeof item === "string");
    } catch { /* A damaged preference does not block the warning. */ }
    if (seen.includes(limit.mark)) return;
    preferences.setItem(LIMIT_STORAGE, JSON.stringify([...seen, limit.mark].slice(-20)));
    setLimitNews({ mark: limit.mark, until: Date.now() + LIMIT_SHOWS_MS });
  }, [limit?.mark, preferences]);
  // What Perry raised on his own and is still open, with the button each carries. The server keeps what is open (and said it to the phone
  // once); here only the id of the one bubble is kept, so a pet started again within minutes of a notice says it once more.
  const notices = useOptionalQuery(api.notices.open, { key }, { missingOk: true }).value;
  const respondNotice = useMutation(api.notices.respond);
  const dismissNotice = useMutation(api.notices.dismiss);
  const dismissUpcoming = useMutation(api.meetings.dismissUpcoming);
  const [noticeUp, setNoticeUp] = useState<{ id: Id<"sent">; until: number } | null>(null);
  const freshNotice = notices?.find((notice) => !notice.quiet && now - notice.at < NOTICE_FRESH_MS)?.id;
  useEffect(() => {
    if (freshNotice) setNoticeUp((before) => before?.id === freshNotice ? before : { id: freshNotice, until: Date.now() + NOTICE_SHOWS_MS });
  }, [freshNotice]);
  const resume = useCallback(() => {
    void setPaused(false).then(() => say("I'm back on", undefined, 2500), (cause) => say("I couldn't resume", errorText(cause), 6000));
  }, [setPaused, say]);
  const updateNow = useCallback(() => {
    setUpdateNews(null);
    // One click: he looks, fetches and installs, and is back in a few minutes.
    void update().then((outcome) => {
      if (outcome === "installing") say("Updating, back in a few minutes", undefined, 6000);
      else if (outcome === "waiting") say("I'll update when I'm done", updates?.busy ? `I'm busy with ${updates.busy}` : undefined, 6000);
      else if (outcome === "current") say("I'm up to date", undefined, 3000);
    });
  }, [update, say, updates?.busy]);
  // What went wrong, said where the click was.
  useEffect(() => {
    if (updateFailure) say("I couldn't update", updateFailure.message, 8000);
  }, [updateFailure?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scheduled things run in the owner's timezone, which only this computer knows: Perry's own, not a laptop taken abroad.
  useEffect(() => {
    if (paired) return;
    void setTimezone({ key, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }).catch(() => {});
  }, [key, paired, setTimezone]);

  // How long the owner has been away, for the server, which then sends reminders to the phone. Nothing here asks anything
  // of the shell or the server on a timer of its own: he reports when something changes (he is shown or hidden, the screen
  // locks or unlocks, the computer sleeps or wakes, the window gains or loses focus, the Talk keys change, the connection
  // comes back), and the shell tells him when holding to talk starts or stops working (pet:hotkey-state).
  // That he is still there the server knows from his open change stream (convex/lib/petLiveness.ts), so there is no
  // heartbeat. What no system tells an app is when the owner goes idle or comes back: that is looked at here, on this
  // computer, as often as is safe (every 30 s at most; not at all while the screen is locked or the computer
  // asleep), and said to the server only when it changes.
  // Refused (this computer removed from Perry's Settings, or the key changed), he is locked out from then on.
  const [refused, setRefused] = useState<string | null>(null);
  if (refused) throw new Error(refused);
  const power = usePower();
  const deviceAway = power.locked || power.suspended;
  const report = useRef<(force?: boolean) => void>(() => {});
  /** Whether the owner was active (idle under PET_ACTIVE_SECONDS) at the last report. */
  const wasActive = useRef<boolean | null>(null);
  /** Locked or asleep: the owner is away whatever the keyboard last said, and no poll runs to find it out. */
  const awayNow = useRef(false);
  useEffect(() => { awayNow.current = deviceAway; }, [deviceAway]);
  useEffect(() => {
    const bridge = window.perryPet;
    if (!bridge) return;
    let gone = false;
    let lastReport = 0;
    report.current = (force) => {
      // Events can come in bunches (focus and visibility together): one report serves them, unless it is forced (the screen locking must not be dropped for a blur just before it).
      if (!force && Date.now() - lastReport < 5_000) return;
      lastReport = Date.now();
      void bridge.idleSeconds().catch(() => 0).then((seconds) => {
        if (gone) return;
        const idle = awayNow.current ? Math.max(seconds, LOCKED_IDLE_SECONDS) : seconds;
        idleNow.current = idle;
        wasActive.current = idle < PET_ACTIVE_SECONDS;
        return presence({ key, idleSeconds: idle, talking: busy.current, ...reported(hotkeyNow.current, lookKeyNow.current, listenKeyNow.current, pasteKeyNow.current) });
      }).catch((error: unknown) => {
        // Not said: the next look at the owner's idle time says it.
        wasActive.current = null;
        if (/dashboard key|removed from Perry/i.test(errorText(error))) setRefused(errorText(error));
      });
    };
    report.current();
    const tell = () => report.current();
    const controller = new AbortController();
    document.addEventListener("visibilitychange", tell, { signal: controller.signal });
    window.addEventListener("focus", tell, { signal: controller.signal });
    window.addEventListener("blur", tell, { signal: controller.signal });
    // Holding to talk starts working (a Mac, once he is given Accessibility), or stops: said by the shell when it happens.
    const unwatch = bridge.onHotkeyState?.((talk) => {
      if ((talk.hold ?? null) === (hotkeyNow.current.hold ?? null)) return;
      hotkeyNow.current = { ...hotkeyNow.current, hold: talk.hold };
      setHotkey(hotkeyNow.current);
      lastReport = 0;
      report.current();
    });
    return () => {
      gone = true;
      controller.abort();
      unwatch?.();
      report.current = () => {};
    };
  }, [key, presence]);
  // Locking, unlocking, sleeping and waking are said the moment they happen; so is the connection coming back (the one catch-up).
  const online = connection === "connected";
  useEffect(() => { report.current(true); }, [deviceAway, online]);
  useEffect(() => {
    if (!power.heartbeatMs || connection !== "connected") return;
    let gone = false;
    const timer = window.setInterval(() => {
      void Promise.resolve(window.perryPet?.idleSeconds() ?? 0).catch(() => 0).then((seconds) => {
        if (!gone && (seconds < PET_ACTIVE_SECONDS) !== wasActive.current) report.current();
      });
    // Local only (nothing leaves this computer unless it changed), and often enough that his word that the owner left is not late.
    }, Math.min(power.heartbeatMs, 30_000));
    return () => { gone = true; window.clearInterval(timer); };
  }, [power.heartbeatMs, connection]);

  // Something Perry added from a chat is news: he says so.
  useEffect(() => {
    if (!board) return;
    const ids = new Set(board.open.map((todo) => todo.id as string));
    if (known.current) {
      const added = board.open.filter((todo) => !known.current!.has(todo.id) && todo.by === "assistant");
      if (added.length && mayRemark("added")) say(added.length === 1 ? `Perry added “${added[0].title}”` : `Perry added ${added.length} to-dos`, added[0].dueAt ? dueLabel(added[0].dueAt) : undefined, 5000, () => { setTab("todos"); setOpen(true); }, { ambient: true });
    }
    known.current = ids;
  }, [board, say, mayRemark]);

  // Other chats with something new in them (a schedule's result, a reply you left for): he says where.
  // Several at once, or one while he is still saying another, are said together, so none is lost.
  // His own chat's reply has its own bubble, below.
  useEffect(() => {
    if (!chats) return;
    const current = new Set(chats.filter((chat) => chat.unseen).map((chat) => chat.id as string));
    if (unseen.current) {
      const fresh = chats.filter((chat) => chat.unseen && !unseen.current!.has(chat.id) && chat.id !== chatId);
      if (fresh.length) {
        const saying = news.current && news.current.until > Date.now() ? news.current.ids : [];
        // Still saying one, this joins it; otherwise only so often, and the chat list keeps the rest.
        if (!saying.length && !mayRemark("news")) { unseen.current = current; return; }
        const ids = [...fresh.map((chat) => chat.id as string), ...saying.filter((id) => current.has(id) && !fresh.some((chat) => chat.id === id))];
        const titles = ids.map((id) => chats.find((chat) => chat.id === id)?.title ?? "a chat");
        const first = fresh[0].id;
        news.current = { ids, until: Date.now() + 8000 };
        say(ids.length === 1 ? `New in ${chatName(titles[0])}` : `New in ${ids.length} chats`, ids.length > 1 ? oneLine(titles.map(chatName).join(", "), 90) : undefined, 8000, () => openChat(first), { ambient: true });
      }
    }
    unseen.current = current;
  }, [chats, say, openChat, chatId, mayRemark]);

  // His own chat's reply, finished while you were not reading it: he holds it up until you do, or for a while (below).
  useEffect(() => {
    if (!petChat || !chatId) return;
    if (petChat.isRunning) {
      writing.current = { since: writing.current?.since ?? Date.now(), text: petStream ?? writing.current?.text ?? "" };
      return;
    }
    if (writing.current && !reading) setReply({ id: chatId, since: writing.current.since, streamed: writing.current.text });
    writing.current = null;
  }, [petChat, petStream, chatId, reading]);
  useEffect(() => { if (reading) setReply((held) => held && held.id === chatId ? null : held); }, [reading, chatId]);
  // The saved reply, kept with it: opening another chat first leaves it still held up, and still worded.
  useEffect(() => {
    if (!reply || reply.id !== chatId) return;
    const saved = newest.find((message) => message.role === "assistant" && message.createdAt >= reply.since)?.text;
    if (saved && saved !== reply.streamed) setReply({ ...reply, streamed: saved });
  }, [reply, chatId, newest]);

  useEffect(() => {
    if (!board) return;
    const times = new Map(board.open.filter(todo => todo.dueAt !== undefined).map(todo => [todo.id as string, todo.dueAt]));
    for (const [id, seen] of headsUp.current) if (times.get(id) !== seen.dueAt) headsUp.current.delete(id);
    for (const [id, dueAt] of notified.current) if (times.get(id) !== dueAt) notified.current.delete(id);
  }, [board]);

  // At its time, a notification from the system as well, once, in case he is behind a full-screen window.
  useEffect(() => {
    if (!board || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    for (const todo of board.open) {
      if (todo.dueAt === undefined || todo.dueAt > now || now - todo.dueAt > 10 * 60_000) continue;
      const mark = `${todo.id}:${todo.dueAt}`;
      if (notified.current.get(todo.id) === todo.dueAt) continue;
      notified.current.set(todo.id, todo.dueAt);
      new Notification(todo.title, { body: `Due ${dueLabel(todo.dueAt, now)}`, tag: mark, silent: false });
    }
  }, [board, now]);

  // Talking: the mic button, or the hotkey from anywhere, which opens his chat already listening.
  // His window keeps whether the hotkey has him listening; when the page stops on its own (its buttons, Esc in
  // the page, a microphone that would not open), it says so at once (voiceDone), so the next press starts again.
  // Not when the hotkey stopped him: by the time what was said is written down, a press may have started him again.
  const { start: listen, stop: stopListening, cancel: cancelListening } = voice;
  const talk = useCallback((sends: boolean) => {
    talkSends.current = sends && localVoiceNow.current.sendsAtOnce;
    setTab("chat"); setNotesOpen(false); setBellOpen(false);
    setOpen(true);
    void listen().then((on) => { if (!on && sends) window.perryPet?.voiceDone(); });
  }, [listen]);
  const heardText = useCallback(async (result: Promise<string>) => {
    const sends = talkSends.current;
    const heardWords = await result;
    if (!heardWords) return;
    const text = applyWords(heardWords, readWords());
    window.perryPet?.setLastHeard?.(text);
    wroteDown.current = sends ? "" : text;
    setDraft((previous) => (previous.trim() ? `${previous.trimEnd()} ${text}` : text));
    if (sends) setSendSignal((count) => count + 1);
    // The first time: he makes something of it, and the welcome page hears.
    if (!preferences.getItem(TRIED_STORAGE)) {
      preferences.setItem(TRIED_STORAGE, "1");
      setOffering(false);
      setFirstWords(true);
      setCheer((count) => count + 1);
      say("Well done!", "That's all it takes. Talk to me from anywhere.", 5000);
      attempt(noteTalked({ key }));
    }
  }, [attempt, key, noteTalked, say, preferences]);
  const retryHeard = useCallback(() => {
    // Back in the box to check, rather than sent: it has been a while since it was said.
    talkSends.current = false;
    setTab("chat"); setNotesOpen(false); setBellOpen(false);
    setOpen(true);
    void heardText(voice.retry());
  }, [heardText, voice.retry]);
  /** Sent from the box: if what he wrote down was corrected first, he learns the spelling. */
  const sentText = useCallback((text: string) => {
    const heard = wroteDown.current;
    wroteDown.current = "";
    if (!heard) return;
    const words = corrections(heard, text);
    if (!words.length) return;
    const saved = readWords();
    for (const [from, to] of words) saved[from.toLowerCase()] = to;
    writeWords(saved);
    setLearned({ words });
  }, []);
  const unlearn = useCallback(() => {
    if (!learned) return;
    const saved = readWords();
    for (const [from] of learned.words) delete saved[from.toLowerCase()];
    writeWords(saved);
    setLearned(null);
  }, [learned]);
  const heard = useCallback((byKeys = false) => {
    if (!byKeys) window.perryPet?.voiceDone();
    return heardText(stopListening());
  }, [heardText, stopListening]);
  const stopTalking = useCallback((byKeys = false) => {
    cancelListening();
    if (!byKeys) window.perryPet?.voiceDone();
  }, [cancelListening]);
  const listeningNow = useRef(false);
  listeningNow.current = voice.state === "listening";
  useEffect(() => {
    const bridge = window.perryPet;
    if (!bridge) return;
    return bridge.onVoice((type) => {
      // Listening from the mic button, which his window knew nothing of: the hotkey is pressed to finish.
      if (type === "start" && listeningNow.current) void heard();
      else if (type === "start") talk(true);
      else if (type === "stop") void heard(true);
      else stopTalking(true);
    });
  }, [talk, heard, stopTalking]);
  // New keys in Settings: he moves to them, and says at once how that went, for Settings to show.
  useEffect(() => {
    const bridge = window.perryPet;
    if (!bridge || !talkKeys) return;
    void bridge.setHotkey(talkKeys).then((result) => {
      // At once, not at the next render: the Look keys' report carries these too.
      hotkeyNow.current = result;
      setHotkey(result);
      void withIdle((idleSeconds) => presence({ key, idleSeconds, talking: busy.current, ...reported(result, lookKeyNow.current, listenKeyNow.current, pasteKeyNow.current) })).catch(() => {});
    }, () => {});
  }, [talkKeys, key, presence]);
  // The same for the Look keys. A pet window from before Look has none, and says it needs a restart.
  useEffect(() => {
    const bridge = window.perryPet;
    if (!bridge || !lookKeys) return;
    const taking = bridge.setLookHotkey ? bridge.setLookHotkey(lookKeys) : Promise.resolve({ hotkey: null, error: "restart" });
    void taking.then((result) => {
      lookKeyNow.current = result;
      setLookKey(result);
      void withIdle((idleSeconds) => presence({ key, idleSeconds, talking: busy.current, ...reported(hotkeyNow.current, result, listenKeyNow.current, pasteKeyNow.current) })).catch(() => {});
    }, () => {});
  }, [lookKeys, key, presence]);
  useEffect(() => {
    if (!meeting.hotkey.hotkey && !meeting.hotkey.error) return;
    void withIdle((idleSeconds) => presence({ key, idleSeconds, talking: busy.current, ...reported(hotkeyNow.current, lookKeyNow.current, meeting.hotkey, pasteKeyNow.current) })).catch(() => {});
  }, [key, presence, meeting.hotkey]);
  // The paste keys, as the others. A pet window from before them has none.
  useEffect(() => {
    const bridge = window.perryPet;
    if (!bridge?.setPasteHotkey || !pasteKeys) return;
    void bridge.setPasteHotkey(pasteKeys).then((result) => {
      pasteKeyNow.current = result;
      setPasteKey(result);
      void withIdle((idleSeconds) => presence({ key, idleSeconds, talking: busy.current, ...reported(hotkeyNow.current, lookKeyNow.current, listenKeyNow.current, result) })).catch(() => {});
    }, () => {});
  }, [pasteKeys, key, presence]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = window.perryPet?.onMeetingNotice?.((kind) => {
      if (kind !== "ask") return;
      clearTimeout(timer);
      setGlance(true);
      timer = setTimeout(() => setGlance(false), 1200);
    });
    return () => { off?.(); clearTimeout(timer); };
  }, []);
  useEffect(() => window.perryPet?.onPasted?.((how) => {
    if (how === "pasted") say("Pasted", undefined, 1500);
    else if (how === "copied") say("Copied", "Paste it where you want it.", 3500);
    else if (how === "nothing") say("Nothing to paste yet", "Talk to me first, then press this again.", 3500);
    else say("I couldn't paste that", undefined, 3500);
  }), [say]);
  // Talking starts or stops: the server hears at once, so an update waits for the end of the sentence.
  const talkingNow = voice.state !== "idle";
  useEffect(() => {
    void withIdle((idleSeconds) => presence({ key, idleSeconds, talking: talkingNow, ...reported(hotkeyNow.current, lookKeyNow.current, listenKeyNow.current, pasteKeyNow.current) })).catch(() => {});
  }, [talkingNow, key, presence]);
  // Show him how, a few times at most, until it has been tried or waved away.
  useEffect(() => {
    if (!window.perryPet || !hotkey.hotkey) return;
    if (preferences.getItem(TRIED_STORAGE)) { setTeachKeys((Number(preferences.getItem(`${TRIED_STORAGE}.uses`)) || 0) < 5); return; }
    setTeachKeys(true);
    const offers = Number(preferences.getItem(OFFERS_STORAGE)) || 0;
    if (offers >= MOST_OFFERS) return;
    preferences.setItem(OFFERS_STORAGE, String(offers + 1));
    setOffering(true);
  }, [hotkey.hotkey, preferences]);
  // Keycaps in the empty chat stop once they have been used a few times.
  useEffect(() => {
    if (voice.state !== "listening") return;
    const uses = (Number(preferences.getItem(`${TRIED_STORAGE}.uses`)) || 0) + 1;
    preferences.setItem(`${TRIED_STORAGE}.uses`, String(uses));
    if (uses >= 5) setTeachKeys(false);
  }, [voice.state, preferences]);
  // A picture of the screen: his chat opens with it in the box, ready for the question.
  const showShot = useCallback((taken: TakenShot) => {
    // What to allow on a Mac, and where, takes a while to read: it stays up longer.
    if (!taken.window && !taken.screen) return say("I couldn't see the screen", taken.error, taken.needs ? 30_000 : 8000);
    setShot({ ...taken, use: taken.window ? "window" : "screen" });
    setTab("chat"); setNotesOpen(false); setBellOpen(false);
    setOpen(true);
  }, [say]);
  useEffect(() => window.perryPet?.onLook?.(showShot), [showShot]);

  // Stop, pause, a lost turn and the desktop switch all withdraw this ID.
  const desktopId = useQuery(api.screen.pending, window.perryPet ? { key } : "skip");
  const reservePicture = useMutation(api.screen.reservePicture);
  const fulfilLook = useMutation(api.screen.fulfil);
  useEffect(() => {
    const pet = window.perryPet;
    if (!desktopId || !pet) return;
    const controller = new AbortController();
    const { signal } = controller;
    const id = desktopId;
    void (async () => {
      try {
        if (!pet.desktop) throw new Error("Restart or update the desktop pet to use this computer.");
        const reply = await pet.desktop(id);
        if (signal.aborted || !reply) return;
        const kept = reply.image ? await keepPicture(reply.image, signal, await reservePicture({ key, id, format: reply.image.startsWith("data:image/jpeg") ? "jpg" : "png" })) : null;
        if (signal.aborted) return;
        if (kept && mayRemark("looked")) say("I looked at your screen", undefined, 6000, undefined, { ambient: true });
        await fulfilLook({ key, id, result: reply.result, path: kept?.path });
      } catch (error) {
        if (signal.aborted) return;
        const message = error instanceof Error ? error.message.replace(/^Error invoking remote method .*?: (?:Error: )?/, "") : String(error);
        if (message.includes("System Settings")) say("Perry needs permission", message, 30000);
        await fulfilLook({ key, id, error: message }).catch(() => {});
      }
    })();
    return () => { controller.abort(); pet.cancelDesktop?.(id); };
  }, [desktopId, key, fulfilLook, reservePicture, say, mayRemark]);

  // The notes page. Listening starting anywhere (its round button, the Listen keys, the dashboard) brings him to it, so
  // the stop is where he looks; the header's Notes button only opens it.
  const listenPhase = meeting.state.phase;
  const heardId = meeting.state.id ?? null;
  // Words jotted on the pad before listening go into the meeting's page when that page mounts, so a session started with
  // the panel shut and something on the pad opens the panel; the pad is never left for the next meeting.
  const padNow = useRef(pad);
  padNow.current = pad;
  useEffect(() => {
    if (listenPhase === "starting" || listenPhase === "listening") { setNotesOpen(true); setBellOpen(false); }
    if (listenPhase === "starting" && padNow.current.trim()) setOpen(true);
    // A new session shows its own meeting, never the last one's (the id comes once it has started).
    if (listenPhase === "starting") setViewId(null);
  }, [listenPhase]);
  useEffect(() => { if (heardId) setViewId(heardId); }, [heardId]);
  const bellNow = useRef(bellOpen);
  bellNow.current = bellOpen;
  const notesNow = useRef(notesOpen);
  notesNow.current = notesOpen;
  const openNotes = useCallback((id?: string) => {
    setBellOpen(false);
    if (id) setViewId(id);
    setNotesOpen(true);
  }, []);
  /** The one way back: a finished write-up is left behind, so the next visit is a fresh pad; one being heard stays. */
  const leaveNotes = useRef(() => {});
  leaveNotes.current = () => {
    setNotesOpen(false);
    // A write-up that was read here is not "ready" in the bell again.
    if (viewId && viewId === meeting.written?.id) setReadySeen(viewId);
    if (listenPhase === "off") setViewId(null);
  };
  const meetingStart = meeting.start;
  const startNotes = useCallback((ask: NotesAsk) => { void meetingStart(ask); }, [meetingStart]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // An Esc that closed a menu or a tip in his panel did only that; one on the notes page goes back from it.
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (busy.current) stopTalking();
      else if (bellNow.current) setBellOpen(false);
      else if (notesNow.current) leaveNotes.current();
      else setOpen(false);
    };
    // Clicking anywhere else closes the panel, as a menu does; what you were writing stays. Not while he listens.
    const onBlur = () => { if (!busy.current) setOpen(false); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("blur", onBlur); };
  }, [stopTalking]);

  const celebrateDone = (todo: TodoView) => {
    const streak = (board?.streak ?? 0) || 1;
    say("Done!", streak > 1 ? `${plural(streak, "day")} in a row` : undefined, 5000, undefined, { undo: () => attempt(setDone({ key, id: todo.id, done: false })) });
  };
  const done = (todo: TodoView) => {
    attempt(setDone({ key, id: todo.id, done: true }).then(() => celebrateDone(todo)));
  };

  // What he has to say, most pressing first: a computer waiting on you, something late, the last minutes
  // before something, a reply you have not read, what he is working on, a heads-up.
  const asking = (approvals ?? []).filter((item) => item.expiresAt > now);
  const unreadUpdates = (inbox ?? []).filter(item => item.kind !== "question").length;
  const timed = (board?.open ?? []).filter((todo) => todo.dueAt !== undefined);
  const late = timed.filter((todo) => todo.dueAt! <= now);
  const next = timed.find((todo) => todo.dueAt! > now);
  const working = Boolean(petChat?.isRunning) && !reading;
  const step = working ? shownStep(activity, now) : undefined;
  const away = !petChat?.isRunning && elsewhere?.running && elsewhere.conversationId !== chatId ? elsewhere : undefined;
  const awayStep = shownStep(away, now);
  // Only so long for each stretch of work elsewhere: it is the owner's attention, and the work is not waiting on it.
  const awayId = away?.conversationId ?? null;
  useEffect(() => { setAwaySeen(awayId ? { id: awayId, since: Date.now() } : null); }, [awayId]);
  const awayShowing = Boolean(awaySeen && awaySeen.id === awayId && now - awaySeen.since < AWAY_SHOWS_MS);
  // How long the step has taken, once that is worth saying.
  const took = (since?: number) => since !== undefined && now - since >= STEP_TIMER_MS ? <Ticking format={(at) => countdown(at - since)} /> : undefined;
  let bubble: ReactNode = null;
  let urgent = false;
  /** What he is saying can wait, so being quiet for an hour holds it back. */
  let ambient = false;
  /** The reply's bubble, when that is what he is holding up, and for how long it stays. */
  let replyUp: { key: string; ms: number } | null = null;
  if (meeting.state.phase !== "off" && !meeting.nativeControls) {
    const listening = meeting.state.phase === "listening";
    const warning = meeting.state.droppedMs ? "Some audio could not be transcribed." : meeting.state.system !== "live" ? /permission/i.test(meeting.state.system ?? "") ? meeting.state.system : "Microphone only. I can't hear the other side yet." : meeting.state.mic !== "live" ? "Computer sound only. I can't hear your microphone." : "Hearing you and the call. Only text is saved.";
    const startedAt = meeting.state.startedAt ?? now;
    bubble = <Bubble id="meeting" title={listening ? <>Listening · <Ticking format={(at) => clockOf(at - startedAt)} /></> : meeting.state.phase === "starting" ? "Opening my ears…" : "Finishing the transcript…"}
      detail={meeting.state.progress !== undefined ? `Downloading speech model: ${Math.round(meeting.state.progress * 100)}%` : warning}>
      {listening && <BubbleButton primary onClick={meeting.stop}>Stop</BubbleButton>}
      {meeting.state.phase === "starting" && <BubbleButton onClick={meeting.stop}>Cancel</BubbleButton>}
      {meeting.state.id && <BubbleButton onClick={() => openPath(`/meetings/${meeting.state.id}`)}>Notes</BubbleButton>}
    </Bubble>;
  } else if (meeting.state.phase === "off" && meeting.state.error) {
    bubble = <Bubble title="I couldn't listen" detail={meeting.state.error} onClose={meeting.clearError} />;
  } else if (meeting.upcoming || meeting.notice) {
    const event = meeting.upcoming;
    bubble = <Bubble id="meeting-upcoming" title={event ? `Starting soon: ${event.title}` : "On a call?"} detail="I can listen and write your notes." onClose={meeting.dismiss}>
      {event?.joinUrl && <BubbleButton primary onClick={() => void meeting.start({ title: event.title, eventId: event.eventId, joinUrl: event.joinUrl })}>Join and take notes</BubbleButton>}
      <BubbleButton primary={!event?.joinUrl} onClick={() => void meeting.start(event ? { title: event.title, eventId: event.eventId } : {})}>Take notes</BubbleButton>
      <BubbleButton onClick={meeting.dismiss}>Not now</BubbleButton>
    </Bubble>;
  } else if (said && said.until > now) {
    const onOpen = said.onOpen;
    const undo = said.undo;
    ambient = Boolean(said.ambient);
    bubble = <Bubble title={said.title} detail={said.detail} onClose={() => setSaid(null)} onOpen={onOpen && (() => { setSaid(null); onOpen(); })}>
      {undo && <BubbleButton onClick={() => { setSaid(null); undo(); }}>Undo</BubbleButton>}
    </Bubble>;
  } else if (pausedAt && pauseHidden !== pausedAt) {
    bubble = (
      <Bubble id="paused" title="I'm paused" detail="Nothing runs until you resume." onClose={() => setPauseHidden(pausedAt)}>
        <BubbleButton primary onClick={resume}>Resume</BubbleButton>
      </Bubble>
    );
  } else if (asking.length) {
    const ask = asking[asking.length - 1];
    urgent = true;
    bubble = (
      <Bubble tone="ask" title={askTitle(ask.runner, ask.kind, ASKS[ask.kind], ask.title)} code={ask.title}
        detail={[ask.chat && `In ${oneLine(ask.chat.title, 40)}`, asking.length > 1 && `${asking.length - 1} more waiting`].filter(Boolean).join(" · ") || undefined}>
        {ask.reviewRequired
          ? <BubbleButton primary onClick={() => { setBellOpen(true); setOpen(true); }}>Review</BubbleButton>
          : <BubbleButton primary onClick={() => attempt(decide({ key, id: ask.id, approved: true }))}>Allow once</BubbleButton>}
        <BubbleButton onClick={() => attempt(decide({ key, id: ask.id, approved: false }))}>Decline</BubbleButton>
        {!ask.reviewRequired && <BubbleButton onClick={() => { setBellOpen(true); setOpen(true); }}>More</BubbleButton>}
      </Bubble>
    );
  } else if (late.length) {
    const todo = late[late.length - 1];
    urgent = true;
    bubble = (
      <Bubble tone="late" title={todo.title} detail={<><Ticking format={(at) => countdown(at - todo.dueAt!)} /> late{late.length > 1 ? ` · ${late.length - 1} more` : ""}</>}>
        <BubbleButton primary onClick={() => done(todo)}>Done</BubbleButton>
        <BubbleButton onClick={() => attempt(pushBack({ key, id: todo.id, minutes: 10 }))}>10 min</BubbleButton>
        <BubbleButton onClick={() => attempt(pushBack({ key, id: todo.id, minutes: 60 }))}>1 hour</BubbleButton>
      </Bubble>
    );
  } else if (next && next.dueAt! - now <= HOLD_MIN * 60_000) {
    urgent = true;
    bubble = (
      <Bubble tone="soon" title={next.title} detail={<>in <Ticking format={(at) => countdown(next.dueAt! - at)} /></>}>
        <BubbleButton primary onClick={() => done(next)}>Done</BubbleButton>
        <BubbleButton onClick={() => attempt(pushBack({ key, id: next.id, minutes: 10 }))}>Later</BubbleButton>
      </Bubble>
    );
  } else if (reply) {
    // The saved reply once it is in; until then, what was streamed of it.
    const saved = reply.id === chatId ? newest.find((message) => message.role === "assistant" && message.createdAt >= reply.since) : undefined;
    // Under the reply, what it took: "Ran 3 commands · read 2 pages".
    const did = reply.id === chatId && activity && !activity.running ? activity.summary : "";
    const words = excerpt(saved?.text || reply.streamed || "…");
    const key = `${reply.id}:${reply.since}`;
    replyUp = { key, ms: REPLY_SHOWS_MS + (words.length + did.length) * REPLY_MS_PER_LETTER };
    ambient = true;
    bubble = <Bubble title={name} detail={words} note={did || undefined} onOpen={() => openChat(reply.id)} onClose={() => setReply(null)}
      onPointer={(on) => setPointerOn(on ? key : null)} />;
  } else if (working) {
    const writing = step?.label === "Writing the reply" && petStream;
    ambient = true;
    bubble = <Bubble id="working" title={step?.label ?? "On it…"} detail={writing ? excerpt(petStream!, true) : took(step?.since)} onOpen={() => openChat(chatId)} />;
  } else if (away && awayStep && awayShowing) {
    const time = took(awayStep.since);
    const where = away.chat || time ? <>{away.chat && `In ${away.chat}`}{away.chat && time && " · "}{time}</> : undefined;
    ambient = true;
    bubble = <Bubble id="elsewhere" title={awayStep.label} detail={where} onOpen={() => openChat(away.conversationId)} />;
  } else if (next) {
    const minutes = (next.dueAt! - now) / 60_000;
    const step = [...HEADS_UP_MIN].reverse().find((mark) => minutes <= mark);
    if (step !== undefined) {
      const previous = headsUp.current.get(next.id);
      const seen = previous && previous.dueAt === next.dueAt ? previous : { dueAt: next.dueAt!, steps: new Map<number, number>() };
      if (seen !== previous) headsUp.current.set(next.id, seen);
      if (!seen.steps.has(step)) seen.steps.set(step, now);
      if (now - seen.steps.get(step)! < HEADS_UP_SHOWS_MS) {
        ambient = true;
        bubble = <Bubble title={`Psst: ${next.title}`} detail={`in ${Math.ceil(minutes)} min`} onClose={() => { if (headsUp.current.get(next.id) === seen) seen.steps.set(step, 0); }} />;
      }
    }
  }
  if (!bubble && limit && limitNews?.mark === limit.mark && limitNews.until > now) {
    ambient = true;
    bubble = (
      <Bubble id="limit" tone={limit.level === "out" ? "late" : "soon"} title={limit.title} detail={limit.detail} onClose={() => setLimitNews(null)}>
        <BubbleButton primary onClick={() => { setLimitNews(null); openPath("/settings/engines?find=Engines"); }}>See usage</BubbleButton>
        <BubbleButton onClick={() => setLimitNews(null)}>OK</BubbleButton>
      </Bubble>
    );
  }
  if (!bubble && updateNews && updateNews > now && updateKind === "available") {
    ambient = true;
    bubble = (
      <Bubble id="update" title="A new version of me is ready" detail="One click updates me. I’m back in a few minutes." onClose={() => setUpdateNews(null)}>
        <BubbleButton primary onClick={updateNow}>Update now</BubbleButton>
        <BubbleButton onClick={() => setUpdateNews(null)}>Later</BubbleButton>
      </Bubble>
    );
  }

  const noticeShown = !bubble && noticeUp && noticeUp.until > now ? notices?.find((notice) => notice.id === noticeUp.id) : undefined;
  if (noticeShown) {
    ambient = true;
    urgent = noticeShown.kind === "health";
    bubble = (
      <Bubble id="notice" title={noticeShown.choice ? "Your rhythm" : NOTICE_HEADING[noticeShown.kind]} detail={noticeWords(noticeShown.text)} onClose={() => setNoticeUp(null)}>
        {noticeShown.choice && <BubbleButton primary onClick={() => attempt(respondNotice({ key, id: noticeShown.id, choice: true }))}>{noticeShown.choice}</BubbleButton>}
        {noticeShown.offer && <BubbleButton primary onClick={() => { setNoticeUp(null); openPath("/chat"); }}>Review</BubbleButton>}
        {noticeShown.actions.map((action, index) => (
          <BubbleButton key={action.label} primary={index === 0} onClick={() => {
            if (action.kind === "open") setNoticeUp(null);
            runNotice(noticeShown, action);
          }}>{action.label}</BubbleButton>
        ))}
        <BubbleButton onClick={() => { setNoticeUp(null); void dismissNotice({ key, id: noticeShown.id }).catch(() => {}); }}>Dismiss</BubbleButton>
      </Bubble>
    );
  }

  // Nothing else to say, and talking has not been tried: he shows how, in the keys it is really on.
  if (!bubble && offering && hotkey.hotkey && meeting.state.phase === "off") {
    ambient = true;
    bubble = (
      <Bubble id="try-talking" title="Say hi to me" onClose={() => { preferences.setItem(OFFERS_STORAGE, String(MOST_OFFERS)); setOffering(false); }}>
        <p className="text-xs leading-relaxed text-muted-foreground">{hotkey.hold ? "Tap " : "Hold "}<Kbd>{describe(hotkey.hotkey, /Mac/.test(navigator.platform))}</Kbd>{hotkey.hold ? ", talk, and tap it again." : " and talk."}</p>
      </Bubble>
    );
  }
  const quiet = quietUntil > now;
  // What the bell holds: decisions waiting, Perry's own notices, the meeting about to start, notes just written.
  const nativeNotes = Boolean(window.perryPet?.startMeeting);
  const briefEvent: BellMeeting | undefined = nativeNotes && meeting.state.phase === "off" ? meeting.calendar?.find((event) => now >= event.startsAt - BRIEF_BEFORE_MS && now < event.endsAt) : undefined;
  const ready = meeting.written && meeting.written.id !== readySeen && !(notesOpen && viewId === meeting.written.id) ? meeting.written : undefined;
  const waiting = needs + (notices?.length ?? 0) + (briefEvent ? 1 : 0) + (ready ? 1 : 0);
  // The chip beside him, most pressing first. Failed: he could not listen, or the computer does not answer.
  const failed = Boolean(meeting.state.error) || (step ?? awayStep)?.label === "Computer unresponsive";
  const status: Status | undefined = failed ? "failed" : urgent || needs > 0 ? "needs" : reply || chats?.some((chat) => chat.unseen) ? "done" : undefined;
  if (ambient && quiet) { bubble = null; replyUp = null; }

  // The reply goes by itself once it has been up a while, counted while it shows and the pointer is not on it; it stays in
  // his chat. What waits on the owner (a yes, something late or about to be) has no such end.
  const shown = open ? null : replyUp;
  const shownKey = shown?.key ?? null;
  useEffect(() => { if (!shownKey) setPointerOn(null); }, [shownKey]);
  useGoesBy(shownKey, shown?.ms ?? 0, pointerOn !== shownKey, dropReply);

  // Follow quiet hours on the owner's clock, including on paired computers.
  // A meeting question (glance) wakes him too, so he can be seen to look up at it.
  const timezone = board?.timezone;
  const minute = Math.floor(now / 60_000) * 60_000;
  const quietHours = useMemo(() => timezone !== undefined && isQuiet(character?.quietHours, timezone, minute), [timezone, character?.quietHours, minute]);
  const offDuty = character?.reactions && (quiet || quietHours);
  const reaction = useReaction(board, meeting.written, meeting.loaded,
    Boolean(character?.reactions && online && !pausedAt && !offDuty && power.restMs && !urgent && !failed
      && !needs && !glance && !petChat?.isRunning && voice.state === "idle" && meeting.state.phase === "off"));
  const outfit = useMemo(() => character?.outfits && timezone ? outfitFor(minute, timezone) : undefined, [character?.outfits, timezone, minute]);
  const onDuty = reaction || Boolean(bubble) || open || urgent || glance || Boolean(petChat?.isRunning) || voice.state !== "idle" || cheer !== cheerSeen.current;
  if (onDuty) {
    // The time now, not the page's last (up to IDLE_TICK_MS old): his nap is counted from the end of what kept him up.
    lastBusy.current = Date.now();
    cheerSeen.current = cheer;
  }
  // Paused, he is off duty whatever else goes on, unless something needs the owner now.
  const asleep = meeting.state.phase !== "off" ? false : pausedAt ? !urgent && !open : !onDuty && now >= awakeUntil && (offDuty || now - lastBusy.current >= NAP_AFTER_MS);
  // The next moment what he shows changes: an approval expiring, a to-do coming up, late or worth a heads-up, a
  // bubble's time ending, his nap. Steps and the panel's own times are looked at more often while they show.
  const moments: number[] = [lastBusy.current + NAP_AFTER_MS, awakeUntil, quietUntil, updateNews ?? 0, limitNews?.until ?? 0, noticeUp?.until ?? 0, said?.until ?? 0];
  for (const item of approvals ?? []) moments.push(item.expiresAt);
  for (const todo of timed) {
    const due = todo.dueAt!;
    moments.push(due, due - HOLD_MIN * 60_000, ...HEADS_UP_MIN.map((mark) => due - mark * 60_000));
    for (const shownAt of headsUp.current.get(todo.id)?.steps.values() ?? []) if (shownAt) moments.push(shownAt + HEADS_UP_SHOWS_MS);
  }
  if (awaySeen) moments.push(awaySeen.since + AWAY_SHOWS_MS);
  moments.push(...meeting.edges, ...(meeting.calendar ?? []).flatMap((event) => [event.startsAt - BRIEF_BEFORE_MS, event.endsAt]));
  for (const since of [step?.since, awayStep?.since]) if (since !== undefined) moments.push(since + STEP_TIMER_MS);
  const wakeAt = Math.min(Number.POSITIVE_INFINITY, ...moments.filter((at) => at > now));
  const idleMs = open ? 1000 : working || away || meeting.state.phase !== "off" ? BUSY_TICK_MS : IDLE_TICK_MS;
  useWakeAt(Math.min(wakeAt + 20, now + idleMs), setNow);
  // Under his name: what he is doing, what waits on you, or a new version of him, a click away.
  const statusLine: ReactNode = offline ? "Can't reach Perry. Trying again…" : pausedAt ? (
    <>Paused ·{" "}
      <Button variant="link" className="h-auto p-0 text-xs" onClick={resume}>Resume</Button>
    </>
  ) : petChat?.isRunning ? `${step?.label ?? "Working on it"}…`
    : waiting ? `${plural(waiting, "thing")} waiting on you`
      : limit ? (
        <Button variant="link" className={cn("h-auto p-0 text-xs font-normal", limit.level === "out" ? "text-destructive" : "text-warning")} onClick={() => openPath("/settings/engines?find=Engines")}>
          {limit.title}
        </Button>
      )
      : ["checking", "downloading", "waiting", "installing", "reloading"].includes(updateKind) ? updateWords(updateKind, { busy: updates?.busy }).title
        : updateKind === "available" || updateKind === "failed" || updateKind === "reload" ? (
            <>{updateKind === "available" ? "A new version is ready" : updateKind === "reload" ? "I’ve been updated" : "The update didn’t finish"} ·{" "}
              <Button variant="link" className="h-auto p-0 text-xs" onClick={updateNow}>{updateKind === "available" ? "Update now" : updateKind === "reload" ? "Reload" : "Try again"}</Button>
            </>
          ) : quiet ? (
            <>Quiet until {new Date(quietUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} ·{" "}
              <Button variant="link" className="h-auto p-0 text-xs" onClick={() => quietFor(0)}>Undo</Button>
            </>
          ) : unreadUpdates ? (
            <Button variant="link" className="h-auto p-0 text-xs font-normal" onClick={() => { setBellOpen(true); setOpen(true); }}>{plural(unreadUpdates, "update")} to read</Button>
          ) : "Here when you need him";
  // The time notes have been taken, as the header's button, the page and the mascot's tag write it.
  const notesSince = meeting.state.startedAt;
  const elapsed = <Ticking format={(at) => clockOf(at - (notesSince ?? at))} />;
  const page = notesOpen && nativeNotes ? (
    <PetNotesPage state={meeting.state} viewId={viewId} backLabel={tab === "todos" ? "To-dos" : "Chat"} onBack={() => leaveNotes.current()}
      pad={pad} onPad={setPad} calendar={meeting.calendar} now={now} hotkey={meeting.hotkey.hotkey} clock={elapsed}
      onStart={startNotes} onStop={meeting.stop} onOpenApp={openPath} />
  ) : null;
  const runNotice = (notice: OpenNoticeView, action: OpenNoticeView["actions"][number]) => {
    if (action.kind === "open") {
      void respondNotice({ key, id: notice.id }).catch(() => {});
      openPath(noticePath(action));
    } else attempt(action.kind === "done" ? setDone({ key, id: action.todoId, done: true }) : pushBack({ key, id: action.todoId, minutes: action.minutes }));
  };
  const panel = (
    <Panel tab={tab} onTab={setTab} onClose={() => setOpen(false)}
      status={meeting.state.phase === "listening" ? "Listening" : statusLine}
      notes={nativeNotes && !page ? (
        <NotesButton state={meeting.state} hotkey={meeting.hotkey.hotkey} clock={elapsed} onOpen={() => openNotes()} />
      ) : undefined}
      bell={
        <PetBell count={waiting} now={now} brief={briefEvent} ready={ready} notices={notices ?? []} onChat={openChat} open={openPath}
          onTakeNotes={(event) => { openNotes(); void meeting.start({ title: event.title, eventId: event.eventId }); }}
          onNotNow={(event) => void dismissUpcoming({ key, eventId: event.eventId }).catch(() => {})}
          onOpenReady={(id) => { setReadySeen(id); openNotes(id); }}
          onNotice={runNotice} onChoice={(notice) => attempt(respondNotice({ key, id: notice.id, choice: true }))} onDismissNotice={(notice) => void dismissNotice({ key, id: notice.id }).catch(() => {})}
          shown={bellOpen} onShown={setBellOpen} />
      }
      mode={meeting.state.phase === "listening" ? "call" : voice.state === "listening" ? "you" : petChat?.isRunning || voice.state === "transcribing" ? "busy" : "idle"}
      menu={<PerryMenu name={name} voice={localVoice} onVoice={changeVoice} quiet={quiet} onQuiet={() => quietFor(quiet ? 0 : Date.now() + QUIET_MS)}
        chat={tab === "chat" && !page ? chatId : null} onOpenPath={openPath} />}
      page={page}>
      {tab === "chat" ? (
        <PetChat chatId={chatId} choosing={choosing} onChatId={setChatId} draft={draft} onDraft={setDraft} open={openPath}
          voice={window.perryPet ? voice : undefined} hotkey={hotkey.hotkey} hold={hotkey.hold ?? null} byHotkey={talkSends.current} sendSignal={sendSignal}
          onTalk={() => talk(false)} onTalkSend={() => void heard()} onTalkCancel={() => stopTalking()} onRetry={retryHeard} onSent={sentText} teachKeys={teachKeys}
          notice={firstWords ? "Well done! That's all it takes. Talk to me from anywhere." : undefined}
          learned={learned ? { text: learned.words.map(([, to]) => to).join(", "), undo: unlearn, dismiss: () => setLearned(null) } : null}
          shot={shot} onShot={setShot} />
      )
        : <PetTodos board={board} now={now} onDone={celebrateDone} onAdded={(title, dueAt) => say(`Got it: ${title}`, dueAt ? dueLabel(dueAt) : undefined, 2500)} />}
    </Panel>
  );
  return (
    <Stage bubble={open ? panel : bubble}>
      <Body mood={meeting.state.phase === "listening" || voice.state === "listening" ? "listening" : urgent ? "urgent" : petChat?.isRunning || voice.state === "transcribing" ? "thinking" : "idle"}
        asleep={asleep} cheer={cheer} glance={glance} reaction={reaction} outfit={outfit} badge={open ? 0 : waiting} onTouch={wake}
        status={status}
        recording={!open && meeting.state.phase === "listening" && window.perryPet?.startMeeting ? elapsed : undefined}
        pose={voice.state === "idle" ? (step ?? awayStep)?.pose : undefined}
        onClick={() => setOpen((value) => !value)} />
    </Stage>
  );
}

/** The hotkeys' standing, as presence reports it: the keys held, why not the ones asked for, and why the Talk keys can only be tapped. */
const standing = (state: HotkeyState) => ({ ...(state.hotkey ? { hotkey: state.hotkey } : {}), ...(state.error ? { error: state.error } : {}) });
const reported = (talk: HotkeyState, look: HotkeyState, listen: HotkeyState, paste: HotkeyState) => {
  const { hotkey, error } = standing(talk);
  const support = window.perryPet?.desktopSupport;
  const desktop = support && {
    ...support,
    ...(window.perryPet?.desktopBatch && { batch: true }),
    ...(window.perryPet?.desktopPoint && { point: true }),
  };
  return { desktop, ...(hotkey ? { hotkey } : {}), ...(error ? { hotkeyError: error } : {}), ...(talk.hold ? { hotkeyHold: talk.hold } : {}), keys: { look: standing(look), listen: standing(listen), paste: standing(paste) } };
};

/** A line or two of a reply, for a bubble: its start, or while it is being written, its end. */
function excerpt(text: string, end = false): string {
  const plain = withoutVisuals(text).replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
  if (plain.length <= 140) return plain;
  return end ? `…${plain.slice(-140)}` : `${plain.slice(0, 140)}…`;
}

/**
 * Calls `onGone` once what `id` names has been up `ms` in all, counting only
 * while `counting`. Another id starts again from nothing; none, nothing counts.
 */
function useGoesBy(id: string | null, ms: number, counting: boolean, onGone: () => void) {
  const spent = useRef({ id, ms: 0 });
  if (spent.current.id !== id) spent.current = { id, ms: 0 };
  useEffect(() => {
    if (!id || !counting) return;
    const up = spent.current;
    const from = Date.now();
    const timer = window.setTimeout(onGone, Math.max(0, ms - up.ms));
    return () => {
      window.clearTimeout(timer);
      up.ms += Date.now() - from;
    };
  }, [id, ms, counting, onGone]);
}

/**
 * Where he stands in his window (pet/main.js): how far up and left of its
 * bottom-right corner, and whether his bubble and panel open below him. The
 * window is kept wholly on screen, and moves round him near an edge. It is
 * as big as his panel (`panel`, the size the owner made it) needs; `spot` is
 * where his spot is from the window's top-left, for dragging him; `toRight`
 * whether the panel grows to the right (the window is at the screen's left
 * edge); `room` the biggest the panel may now be made.
 */
type Place = { x: number; y: number; below: boolean; spot?: { x: number; y: number }; panel?: Size; toRight?: boolean; room?: Size };
type Size = { width: number; height: number };
const CORNER: Place = { x: 0, y: 0, below: false };
/** What the panel is, in a plain browser or a pet window from before it could be resized. */
const PANEL_START: Size = { width: 372, height: 480 };
const PANEL_MIN: Size = { width: 340, height: 420 };
const PlaceContext = createContext<Place>(CORNER);

/**
 * The window's contents: him, in its bottom-right corner or where the window
 * says he is, and the panel or a bubble above him, or below him near the top
 * of the screen. A bubble points at him; near the left edge, rather than
 * leave the window, it goes over to his right.
 */
function Stage({ bubble, children }: { bubble: ReactNode; children: ReactNode }) {
  const [place, setPlace] = useState(CORNER);
  useEffect(() => window.perryPet?.onPlace?.(setPlace), []);
  // The window has room round him only while there is something to show in it (a bubble, the panel, a toast), and for a moment after the last has gone, so an exit is not cut short.
  const { toasts } = useSonner();
  const shown = Boolean(bubble) || toasts.length > 0;
  const [roomy, setRoomy] = useState(shown);
  if (shown && !roomy) setRoomy(true);
  useEffect(() => window.perryPet?.room?.(roomy), [roomy]);
  useEffect(() => {
    if (shown) return;
    const timer = window.setTimeout(() => setRoomy(false), 700);
    return () => window.clearTimeout(timer);
  }, [shown]);
  return (
    <PlaceContext.Provider value={place}>
      <main className="fixed inset-0 grid select-none overflow-hidden p-3" style={{ gridTemplateRows: `minmax(0, 1fr) auto ${-place.y}px` }}>
        <div className={cn("flex min-h-0 justify-end", place.below ? "row-start-3 items-start pt-2.5" : "row-start-1 items-end pb-1")}>
          <AnimatePresence mode="wait">{bubble}</AnimatePresence>
          {/* From the bubble's right edge to his, given up as far as it takes to keep the bubble in the window. */}
          <span aria-hidden className="min-w-0 shrink" style={{ flexBasis: 28 - place.x }} />
        </div>
        <div className="row-start-2 justify-self-end" style={{ marginRight: 4 - place.x }}>{children}</div>
      </main>
    </PlaceContext.Provider>
  );
}

type Tone = "late" | "soon" | "ask";

/** Something he says. With onOpen, a click on it opens what it is about. */
function Bubble({ id, title, detail, note, code, tone, onClose, onOpen, onPointer, children }: {
  /** Keeps it the same bubble while its words change, as a step does. */
  id?: string;
  title: ReactNode; detail?: ReactNode;
  /** A quiet last line, like what a reply took. */
  note?: string;
  code?: string; tone?: Tone; onClose?: () => void; onOpen?: () => void;
  /** The pointer comes onto it, and goes. */
  onPointer?: (on: boolean) => void;
  children?: ReactNode;
}) {
  const { x, below } = useContext(PlaceContext);
  // Its point, over him (a little to his left), wherever the bubble had to go to stay in the window (Stage).
  const point = `max(14px, min(calc(100% - 54px), calc(100vw - ${106 - x}px)))`;
  const rise = below ? -1 : 1;
  return (
    <motion.div
      key={id ?? `${typeof title === "string" ? title : ""}:${tone ?? ""}`}
      data-solid
      role="status"
      initial={{ opacity: 0, y: 10 * rise, scale: 0.92 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 6 * rise, scale: 0.96 }}
      transition={{ type: "spring", stiffness: 420, damping: 28 }}
      style={{ transformOrigin: `calc(${point} + 7px) ${below ? "0%" : "100%"}` }}
      onClick={onOpen}
      onPointerEnter={onPointer && (() => onPointer(true))}
      onPointerLeave={onPointer && (() => onPointer(false))}
      className={cn(
        "group/bubble relative w-max min-w-[176px] max-w-[300px] shrink-0 rounded-2xl border bg-popover px-3.5 py-3 text-popover-foreground shadow-overlay",
        tone === "late" && "border-destructive/45",
        tone === "ask" && "border-warning/55",
        onOpen && "cursor-pointer",
      )}
    >
      <span aria-hidden style={{ left: point }} className={cn("absolute size-3.5 rotate-45 bg-popover",
        below ? "-top-[7px] rounded-tl-[3px] border-t border-l" : "-bottom-[7px] rounded-br-[3px] border-r border-b",
        tone === "late" && "border-destructive/45", tone === "ask" && "border-warning/55")} />
      {onClose && (
        <Button variant="ghost" size="icon-xs" className="absolute top-1.5 right-1.5 size-5 rounded-full text-muted-foreground" aria-label="Hide"
          onClick={(event) => { event.stopPropagation(); onClose(); }}>
          <XIcon />
        </Button>
      )}
      <p className={cn("text-sm font-semibold leading-snug tracking-[-0.005em]", onClose && "pr-5", onOpen && "group-hover/bubble:text-primary")}>{title}</p>
      {code && <pre className="mt-1.5 max-h-16 overflow-hidden rounded-md bg-muted px-2 py-1 font-mono text-2xs whitespace-pre-wrap [overflow-wrap:anywhere]">{code.slice(0, 160)}</pre>}
      {detail && <p className={cn("mt-0.5 text-xs text-pretty nums", tone === "late" ? "font-medium text-destructive" : tone === "soon" ? "font-medium text-warning" : "text-muted-foreground")}>{detail}</p>}
      {note && <p className="mt-1.5 text-2xs text-muted-foreground/80">{note}</p>}
      {children && <div className="mt-2.5 flex gap-1.5">{children}</div>}
    </motion.div>
  );
}

/** A bubble's answer: the one it is for, filled; the rest outlined. A click answers, and does not open what the bubble is about. */
function BubbleButton({ primary, onClick, children }: { primary?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button variant={primary ? "default" : "outline"} size="sm" className="px-3" onClick={(event) => { event.stopPropagation(); onClick(); }}>
      {children}
    </Button>
  );
}

/**
 * The platypus, as a still image (PerryFigure): what he is doing is the pose he
 * stands in (arms folded, a hand to his ear while he listens, a hand to his chin
 * while he thinks, behind the laptop while he works on the computer, the
 * magnifier while he looks, the key when something needs your yes, a hop when a
 * thing is done, worried over the circle that hides him, eyes shut when off duty). He bobs, and
 * fidgets when something needs you. With nothing going on he is off duty,
 * dimmed, and dozing. A number on him is what is waiting in the bell; a red
 * dot and the time are notes being taken. A click opens his panel; a drag
 * moves him, and dropped on the circle that shows at the bottom middle of the
 * screen while he is dragged, he hides.
 */
function Body({ mood, pose, status, level = 0, asleep, cheer = 0, glance = false, reaction, outfit, badge = 0, recording, onClick, onTouch }: {
  mood: "idle" | "urgent" | "thinking" | "listening";
  /** Whether a step is going on (he is at work); what it is is in his bubble. */
  pose?: Pose;
  /** What is waiting on the owner, as the chip beside him: something needs them, a reply is ready, something failed. */
  status?: Status;
  level?: number;
  /** Off duty, napping. */
  asleep: boolean;
  cheer?: number; badge?: number; onClick: () => void;
  /** Notes are being taken and his panel is shut: how long, under him, and a red dot on him. Clicking him opens the panel, where Stop is. */
  recording?: ReactNode;
  glance?: boolean;
  reaction?: Reaction;
  outfit?: PerryOutfit;
  /** Pressed on: he wakes. */
  onTouch?: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const reduced = usePetReducedMotion();
  const controls = useAnimationControls();
  const [hopping, setHopping] = useState(false);
  const figure = useRef<PerryFigureHandle>(null);
  // Standing still: after `power.restMs` with no pointer over him, no new event and no change of what he is doing, his endless
  // loops (the rig's, and the bob below) stop. Hover cues and the animation of anything new still play, then he settles again.
  const power = usePower();
  const [resting, setResting] = useState(false);
  const last = useRef(0);
  const forced = power.restMs === 0;
  const stayStill = useRef(false);
  stayStill.current = forced || reduced || asleep || Boolean(reaction);
  const stir = useCallback(() => {
    last.current = performance.now();
    // Locked, asleep or hot: he stays still whatever happens.
    if (stayStill.current) return;
    figure.current?.wake();
    setResting(false);
  }, []);
  const drag = useRef<{ x: number; y: number; lastX: number; lastY: number; left: number; top: number; moved: boolean } | null>(null);
  const dragEvents = useRef<AbortController | null>(null);
  const dragged = useRef(false);
  useEffect(() => () => {
    dragEvents.current?.abort();
    if (drag.current?.moved) window.perryPet?.dragEnd();
    drag.current = null;
  }, []);
  // Held over the circle that hides him, he looks down at it, worried.
  const [armed, setArmed] = useState(false);
  useEffect(() => window.perryPet?.onArmed(setArmed), []);
  // Dragged, he goes from his spot, which is where the window is only while he stands in its corner.
  const place = useContext(PlaceContext);

  // Woken, he hops unless the wake-up has its own cue.
  const wasAsleep = useRef(asleep);
  useEffect(() => {
    const woke = wasAsleep.current && !asleep;
    wasAsleep.current = asleep;
    if (reduced || forced) {
      controls.stop();
      controls.set({ y: 0, scaleX: 1, scaleY: 1 });
      return;
    }
    if (!woke || reaction) return;
    void controls.start({
      y: [0, 0, -14, 0, -3, 0],
      scaleY: [1, 0.9, 1.08, 0.95, 1.02, 1],
      scaleX: [1, 1.08, 0.94, 1.04, 0.99, 1],
      transition: { duration: 0.75, times: [0, 0.3, 0.5, 0.7, 0.85, 1], ease: "easeOut" },
    });
  }, [asleep, controls, reduced, reaction, forced]);

  // The first voice interaction still gets its own hop.
  useEffect(() => {
    if (!cheer || forced) return;
    setHopping(true);
    const timer = setTimeout(() => setHopping(false), 1100);
    if (!reduced) void controls.start({ y: [0, -26, 0, -8, 0], transition: { duration: 0.7, ease: "easeOut" } });
    return () => clearTimeout(timer);
  }, [cheer, controls]); // Only a new cheer, never a change of motion preference.

  const down = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    dragEvents.current?.abort();
    dragged.current = false;
    onTouch?.();
    event.currentTarget.setPointerCapture(event.pointerId);
    const spot = place.spot ?? place;
    drag.current = { x: event.screenX, y: event.screenY, lastX: event.screenX, lastY: event.screenY, left: window.screenX + spot.x, top: window.screenY + spot.y, moved: false };
    // Letting go ends the drag wherever the pointer is, even if something took the capture from him on the way.
    const controller = new AbortController();
    dragEvents.current = controller;
    window.addEventListener("pointerup", up, { capture: true, once: true, signal: controller.signal });
    window.addEventListener("pointercancel", cancelDrag, { capture: true, once: true, signal: controller.signal });
  };
  const move = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const start = drag.current;
    if (!start) return;
    const dx = event.screenX - start.x;
    const dy = event.screenY - start.y;
    if (!start.moved && Math.hypot(dx, dy) < 4) return;
    if (!start.moved) {
      const box = ref.current?.getBoundingClientRect();
      if (box) window.perryPet?.dragStart(Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2));
      figure.current?.dragStart();
      start.lastX = start.x;
      start.lastY = start.y;
    }
    start.moved = true;
    window.perryPet?.moveTo(Math.round(start.left + dx), Math.round(start.top + dy));
    // He swings from the hat by how far the pointer went since the last move.
    figure.current?.dragMove(event.screenX - start.lastX, event.screenY - start.lastY);
    start.lastX = event.screenX;
    start.lastY = event.screenY;
  };
  const up = () => {
    dragEvents.current?.abort();
    dragEvents.current = null;
    const start = drag.current;
    drag.current = null;
    if (start?.moved) { dragged.current = true; window.perryPet?.dragEnd(); figure.current?.dragEnd(); }
  };
  const cancelDrag = () => {
    dragEvents.current?.abort();
    dragEvents.current = null;
    if (drag.current?.moved) { window.perryPet?.dragEnd(); figure.current?.dragEnd(); }
    drag.current = null;
  };

  // What he is doing, as the animation he plays: off duty, something failed, something needs the owner, a reply is
  // ready, at work, or just standing there. Dragged and waving are his own (figure).
  const rigPose: PerryPose = asleep ? "asleep" : status === "failed" ? "failed" : mood === "urgent" || glance || status === "needs" ? "needs-you"
    : reaction ?? (hopping || status === "done" ? "done" : mood === "thinking" || pose ? "working" : "idle");
  // At rest only the rig's occasional gestures move, and a reaction settles onto his paws once. A second perpetual
  // bob would keep the whole window drawing.
  const bob = asleep || reaction || reduced || mood === "idle" ? STILL
      // A few fidgets, then still: his bubble and badge go on saying it, and motion that never stops stops being seen.
      : mood === "urgent" ? { rotate: [0, -5, 5, -3, 0, 0, 0], y: [0, -4, 0, 0, 0, 0, 0], transition: { duration: 2.4, repeat: 2 } }
        : mood === "thinking" ? { rotate: [0, 3, 0, -3, 0], transition: { duration: 2.8, repeat: Infinity, ease: "easeInOut" as const } }
          : { y: -2, scale: 1 + level * 0.06, transition: { duration: 0.08 } };

  // The pointer over him, his bubble or his panel, a key, or anything new for him to say.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    window.addEventListener("mousemove", (event) => { if ((event.target as Element | null)?.closest?.("[data-solid]")) stir(); }, { passive: true, signal });
    window.addEventListener("pointerdown", stir, { passive: true, signal });
    window.addEventListener("keydown", stir, { passive: true, signal });
    const unstir = onPetStir(stir);
    return () => { controller.abort(); unstir(); };
  }, [stir]);
  // What he is doing, or what is waiting on the owner, changed: he moves, and the clock starts again.
  const reacting = useRef(false);
  useLayoutEffect(() => {
    const settling = reacting.current && (rigPose === "idle" || rigPose === "done");
    reacting.current = Boolean(reaction);
    if (reaction || settling || asleep || forced || reduced) {
      figure.current?.rest();
      setResting(true);
    } else stir();
  }, [stir, rigPose, mood, status, badge, glance, reaction, cheer, asleep, reduced, power.restMs, Boolean(recording)]); // eslint-disable-line react-hooks/exhaustive-deps
  // Nothing for this long, and he stands still. One timer, set again when it wakes, and gone with him; none while he listens.
  useEffect(() => {
    if (resting || mood === "listening") return;
    const wait = () => power.restMs - (performance.now() - last.current);
    const check = () => {
      const left = wait();
      if (left > 0) { timer = window.setTimeout(check, left); return; }
      figure.current?.rest();
      setResting(true);
    };
    let timer = window.setTimeout(check, Math.max(0, wait()));
    return () => window.clearTimeout(timer);
  }, [resting, mood, power.restMs]);

  return (
    <motion.div animate={controls} className="relative shrink-0" style={{ transformOrigin: "50% 100%" }}>
      {/* His shadow is its own still piece under him: a filter on the figure itself would run again on every frame he moves. */}
      <span aria-hidden className="pointer-events-none absolute inset-x-[20%] bottom-[3%] h-[9%] rounded-[50%] bg-black/25 blur-[5px] dark:bg-black/40" />
      {/* Over the circle that hides him, he shrinks into it, so it and what it says stay in sight. */}
      <motion.div animate={{ scale: armed ? 0.5 : 1 }} transition={{ type: "spring", stiffness: 420, damping: 26 }}>
      <motion.button
        ref={ref}
        type="button"
        data-solid
        data-state={asleep ? "asleep" : "awake"}
        aria-label={`Perry. Click to open him${recording ? "; taking notes" : ""}${badge ? `; ${badge} waiting on you` : ""}; drag to move him.`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={cancelDrag}
        onClick={(event) => {
          if (event.detail > 0 && dragged.current) { dragged.current = false; return; }
          // Three quick clicks: the easter egg, Perry on all fours (the third does not also open or close his panel).
          if (event.detail === 3) { figure.current?.pet(); return; }
          // The quick clicks on the way to the third only wave; they do not also open and shut his panel (0 is the keyboard).
          if (event.detail > 1) return;
          figure.current?.wave();
          onClick();
        }}
        className="block w-[104px] cursor-pointer touch-none rounded-3xl outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
        animate={reduced || forced ? { ...STILL, transition: { duration: 0 } } : resting && mood !== "urgent" ? STILL : bob}
        style={{ transformOrigin: "50% 100%" }}
      >
        <PerryFigure ref={figure} pose={rigPose} outfit={outfit} still={forced} dim={asleep} className="pointer-events-none h-auto w-full" />
      </motion.button>
      </motion.div>
      <StatusBadge status={asleep ? undefined : status} />
      {recording && (
        <>
          <span aria-hidden className="pointer-events-none absolute top-3 left-3 grid size-5 place-items-center rounded-full border-2 border-background bg-destructive shadow">
            <i className="size-1.5 rounded-full bg-background motion-safe:animate-pulse" />
          </span>
          {/* Over his feet, inside the button, so a click on it is a click on him. */}
          <span role="timer" aria-label="Taking notes" className="pointer-events-none absolute bottom-1 left-1/2 -translate-x-1/2 rounded-full bg-destructive px-2 py-px text-2xs font-semibold text-background shadow">
            {recording}
          </span>
        </>
      )}
      {badge > 0 && (
        <span className="pointer-events-none absolute top-1 right-0 grid h-5 min-w-5 place-items-center rounded-full bg-warning px-1.5 text-2xs font-bold text-background shadow" aria-hidden>
          {badge}
        </span>
      )}
    </motion.div>
  );
}

/** What waits on the owner: something needs them (a red clock), a reply is ready and unread (a green check), something failed (a red "!"). Nothing while he only works: his animation says that. */
type Status = "needs" | "done" | "failed";
const STATUS = {
  needs: { label: "Needs you", tone: "bg-destructive", icon: <ClockIcon className="size-3.5" strokeWidth={3} aria-hidden /> },
  done: { label: "Reply ready", tone: "bg-success", icon: <CheckIcon className="size-3.5" strokeWidth={3.5} aria-hidden /> },
  failed: { label: "Something failed", tone: "bg-destructive", icon: <span className="text-sm leading-none font-black" aria-hidden>!</span> },
} as const;

/** Beside him, low on his left: a small round chip, popped in, with the status. */
function StatusBadge({ status }: { status?: Status }) {
  const shown = status && STATUS[status];
  return (
    <AnimatePresence>
      {shown && (
        <motion.span
          key={status} role="img" aria-label={shown.label} data-status={status}
          initial={{ opacity: 0, scale: 0.4 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.4 }}
          transition={{ type: "spring", stiffness: 500, damping: 26 }}
          className={cn("pointer-events-none absolute bottom-6 -left-1 grid size-6 place-items-center rounded-full border-2 border-background text-white shadow-md", shown.tone)}
        >
          {shown.icon}
        </motion.span>
      )}
    </AnimatePresence>
  );
}

/**
 * His panel: a small Perry, with your chats and your to-dos. His menu is his name, the bell holds what waits on you, and
 * the Notes button opens the notes page, which covers the tabs (`page`) and is left by its own way back.
 */
function Panel({ tab, onTab, status, notes, bell, mode, menu, page, onClose, children }: {
  tab: Tab; onTab: (tab: Tab) => void;
  /** What he is up to, under his name. */
  status: ReactNode;
  /** The Notes button, beside the bell. */
  notes?: ReactNode;
  bell: ReactNode;
  /** What he is doing, as the colour of his dot: listening to you, to a call, working on something, or nothing. */
  mode: "you" | "call" | "busy" | "idle";
  menu: ReactNode;
  page: ReactNode;
  onClose: () => void; children: ReactNode;
}) {
  const tabs: Array<[Tab, string, typeof MessageCircleIcon]> = [["chat", "Chat", MessageCircleIcon], ["todos", "To-dos", ListTodoIcon]];
  // Above him, or below him near the top of the screen; shorter where there is less room.
  const { below, panel = PANEL_START } = useContext(PlaceContext);
  return (
    <motion.section
      key="panel"
      data-solid
      aria-label="Perry"
      initial={{ opacity: 0, y: below ? -12 : 12, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: below ? -8 : 8, scale: 0.97 }}
      transition={{ type: "spring", stiffness: 420, damping: 30 }}
      style={{ transformOrigin: below ? "85% 0%" : "85% 100%", width: panel.width, height: panel.height }}
      className="relative flex max-h-full max-w-[calc(100vw-1.5rem)] shrink-0 flex-col overflow-hidden rounded-[20px] border bg-background text-foreground shadow-overlay"
    >
      <ResizeGrips size={panel} />
      <header className="@container/head flex items-center gap-1.5 py-3 pr-3 pl-4">
        <span className="relative mr-0.5 shrink-0">
          <PerryHead size="sm" className="size-9 rounded-full bg-brand-soft" />
          <span className={cn("absolute right-0 bottom-0 size-2.5 rounded-full border-2 border-background", mode === "call" ? "bg-destructive" : mode === "you" ? "animate-status-pulse bg-primary" : mode === "busy" ? "animate-status-pulse bg-muted-foreground" : "bg-success")} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          {menu}
          <p className="line-clamp-2 text-xs leading-tight text-muted-foreground" aria-live="polite">{status}</p>
        </div>
        {bell}
        {notes}
        <PetTip label="Close" side="bottom">
          <Button variant="ghost" size="icon" className="text-muted-foreground" aria-label="Close" onClick={onClose}><XIcon /></Button>
        </PetTip>
      </header>
      {page ?? (
        <Tabs value={tab} onValueChange={(value) => onTab(value as Tab)} className="min-h-0 flex-1 gap-0">
          <TabsList aria-label="Perry" className="mx-3 mb-2.5 grid h-9! w-auto grid-cols-2 rounded-xl">
            {tabs.map(([value, label, Icon]) => (
              <TabsTrigger key={value} value={value} className="rounded-[9px] text-xs">
                <Icon className="size-3.5" aria-hidden />
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value={tab} className="flex min-h-0 flex-col">{children}</TabsContent>
        </Tabs>
      )}
    </motion.section>
  );
}

/**
 * The panel's free edges and corner, the ones away from him: the top and left
 * (the bottom and left below him; the right once the window is at the left
 * edge of the screen). Dragged, they ask the window for a size, once a
 * frame; it answers with the place, and the panel is the size it says.
 * Double-clicked, the panel goes back to the size it started at.
 */
function ResizeGrips({ size }: { size: Size }) {
  const { below, toRight, room } = useContext(PlaceContext);
  const resize = window.perryPet?.resize;
  const limit = useRef(room);
  limit.current = room;
  const drag = useRef<{ x: number; y: number; width: number; height: number; sx: number; sy: number } | null>(null);
  const events = useRef<AbortController | null>(null);
  const frame = useRef(0);
  const asked = useRef<Size | null>(null);
  const send = () => {
    frame.current = 0;
    const next = asked.current;
    asked.current = null;
    if (next) window.perryPet?.resize?.("move", next.width, next.height);
  };
  const stop = () => {
    events.current?.abort();
    events.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (!drag.current) return;
    drag.current = null;
    // The last size asked for is not lost to a frame that never came.
    send();
    window.perryPet?.resize?.("end");
  };
  // Gone mid-drag (the panel closed, or the page went): the window is told it is over, and nothing is left running.
  useEffect(() => stop, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!resize) return null;
  const sign = { x: toRight ? 1 : -1, y: below ? 1 : -1 };
  const down = (axes: { x: boolean; y: boolean }) => (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    stop();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.screenX, y: event.screenY, width: size.width, height: size.height, sx: axes.x ? sign.x : 0, sy: axes.y ? sign.y : 0 };
    window.perryPet?.resize?.("start");
    // Letting go ends it wherever the pointer is, even if something took the capture on the way.
    const controller = new AbortController();
    events.current = controller;
    window.addEventListener("pointerup", stop, { capture: true, signal: controller.signal });
    window.addEventListener("pointercancel", stop, { capture: true, signal: controller.signal });
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const start = drag.current;
    if (!start) return;
    // The size the pointer is at, within what the screen has room for. Past a limit, the pointer's start is moved up to it, so coming back shrinks at once.
    const fit = (from: number, direction: number, now: number, at: number, low: number, high: number) => {
      if (!direction) return { value: from, at };
      const raw = from + direction * (now - at);
      const value = Math.min(Math.max(raw, low), Math.max(low, high));
      return { value, at: at + direction * (raw - value) };
    };
    const w = fit(start.width, start.sx, event.screenX, start.x, PANEL_MIN.width, limit.current?.width ?? Infinity);
    const h = fit(start.height, start.sy, event.screenY, start.y, PANEL_MIN.height, limit.current?.height ?? Infinity);
    start.x = w.at;
    start.y = h.at;
    asked.current = { width: w.value, height: h.value };
    if (!frame.current) frame.current = requestAnimationFrame(send);
  };
  const reset = () => { stop(); window.perryPet?.resize?.("reset"); };
  const edge = "absolute z-10 touch-none";
  const grip = (axes: { x: boolean; y: boolean }) => ({ onPointerDown: down(axes), onPointerMove: move, onDoubleClick: reset });
  return (
    <>
      <span aria-hidden {...grip({ x: true, y: false })} className={cn(edge, "inset-y-5 w-1.5 cursor-ew-resize", toRight ? "right-0" : "left-0")} />
      <span aria-hidden {...grip({ x: false, y: true })} className={cn(edge, "inset-x-5 h-1.5 cursor-ns-resize", below ? "bottom-0" : "top-0")} />
      <span aria-hidden {...grip({ x: true, y: true })}
        className={cn(edge, "grid size-5 place-items-center text-muted-foreground/50 transition-colors hover:text-foreground", toRight === below ? "cursor-nwse-resize" : "cursor-nesw-resize", toRight ? "right-0" : "left-0", below ? "bottom-0" : "top-0")}>
        <svg viewBox="0 0 8 8" className="size-2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"
          style={{ transform: `scale(${toRight ? -1 : 1}, ${below ? -1 : 1})` }}><path d="M1 7V1h6" /></svg>
      </span>
    </>
  );
}

/** His menu, his name: how talking works on this computer, keeping quiet for a while, and the way on to Perry himself. */
function PerryMenu({ name, voice, onVoice, quiet, onQuiet, chat, onOpenPath }: { name: string; voice: LocalVoice; onVoice: (change: Partial<LocalVoice>) => void; quiet: boolean; onQuiet: () => void; chat: PetChatId; onOpenPath: (path: string) => void }) {
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const load = () => void navigator.mediaDevices.enumerateDevices().then((devices) => setMicrophones(devices.filter((device) => device.kind === "audioinput" && device.deviceId !== "default" && device.deviceId !== "communications")), () => {});
  const here = Boolean(window.perryPet);
  return (
    <DropdownMenu onOpenChange={(open) => { if (open && here) load(); }}>
      <DropdownMenuTrigger render={<button type="button" aria-label={`${name}'s menu`} title="Voice, quiet for an hour, open Perry"
        className="-my-0.5 -ml-1.5 inline-flex max-w-full items-center gap-px rounded-lg py-px pr-1 pl-1.5 text-sm font-semibold tracking-[-0.01em] outline-none hover:bg-accent aria-expanded:bg-accent focus-visible:ring-3 focus-visible:ring-ring/40" />}>
        <span className="truncate">{name}</span><ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent data-solid align="start" className="w-[252px]">
        {here && (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel>Voice · microphone</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={voice.microphone ?? ""} onValueChange={(value) => {
                onVoice({ microphone: (value as string) || undefined });
                // Meetings hear the same microphone; the listening window knows it by name, as its device ids differ.
                // A microphone with no name yet (no permission given) is left out rather than saved as the default.
                const label = value ? microphones.find((device) => device.deviceId === value)?.label : "";
                if (label !== undefined && (label || !value)) window.perryPet?.setMicrophone?.(label);
              }}>
                <DropdownMenuRadioItem value="">Computer's default</DropdownMenuRadioItem>
                {microphones.map((device, index) => <DropdownMenuRadioItem key={device.deviceId} value={device.deviceId}><span className="truncate">{device.label || `Microphone ${index + 1}`}</span></DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem checked={voice.sounds} onCheckedChange={(checked) => onVoice({ sounds: Boolean(checked) })}>Sounds when listening</DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={voice.sendsAtOnce} onCheckedChange={(checked) => onVoice({ sendsAtOnce: Boolean(checked) })}>Send what I say right away</DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onClick={onQuiet}>{quiet ? "Stop being quiet" : "Quiet for an hour"}</DropdownMenuItem>
        {chat && <DropdownMenuItem onClick={() => onOpenPath(`/chat/${chat}`)}>Open this chat in Perry<ExternalLinkIcon className="ml-auto size-3.5 text-muted-foreground" aria-hidden /></DropdownMenuItem>}
        <DropdownMenuItem onClick={() => onOpenPath("/")}>Open Perry<ExternalLinkIcon className="ml-auto size-3.5 text-muted-foreground" aria-hidden /></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PetTodos({ board, now, onDone, onAdded }: {
  board: Board | undefined;
  now: number;
  onDone: (todo: TodoView) => void;
  onAdded: (title: string, dueAt?: number) => void;
}) {
  /** The to-do just removed, for a few seconds, with a way to bring it back. */
  const [removed, setRemoved] = useState<{ title: string; undo: () => void } | null>(null);
  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [removed]);
  /** What did not go through: said here, since his bubbles wait behind an open panel. */
  const [problem, setProblem] = useState("");
  const onProblem = setProblem;
  useEffect(() => {
    if (!problem) return;
    const timer = window.setTimeout(() => setProblem(""), 8_000);
    return () => window.clearTimeout(timer);
  }, [problem]);
  const key = useDashboardKey();
  const endDay = useMutation(api.todos.endDay);
  const [ending, setEnding] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const leftToday = (board?.open ?? []).filter((todo) => todo.dueAt !== undefined && todo.dueAt < midnight.getTime()).length;

  return (
    <>
      <QuickAdd autoFocus onAdded={onAdded} className="px-3" />
      <ScrollArea className="min-h-0 flex-1">
      <div className="px-1.5 pb-1">
        {board === undefined ? <div className="space-y-2 px-2.5 py-3" role="status" aria-label="Loading"><Skeleton className="h-5 w-3/4" /><Skeleton className="h-5 w-2/3" /><Skeleton className="h-5 w-1/2" /></div>
          : board.open.length === 0 ? (
            <Empty title={board.doneToday.length ? "All done for now" : "Nothing on your list"} />
          ) : (<>
            <div className="flex items-center gap-2 px-2.5 pt-1 pb-0.5">
              <p className="flex-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                {leftToday ? `${leftToday} left today` : `${board.open.length} to do`}
              </p>
              <StreakBadge days={board.streak} />
            </div>
            <TodoRows todos={board.open} now={now} compact onDone={onDone} onProblem={onProblem} onRemoved={(todo, undo) => setRemoved({ title: todo.title, undo })} />
          </>)}
        {board && board.doneToday.length > 0 && (
          <div className="px-1 pt-1.5">
            <Button variant="ghost" size="xs" className="px-1.5 text-muted-foreground" onClick={() => setShowDone((value) => !value)} aria-expanded={showDone}>
              <CheckIcon className="size-3.5 text-success" aria-hidden />{board.doneToday.length} done today
            </Button>
            {showDone && <TodoRows todos={board.doneToday} now={now} compact onProblem={onProblem} onRemoved={(todo, undo) => setRemoved({ title: todo.title, undo })} />}
          </div>
        )}
      </div>
      </ScrollArea>
      {problem && <p className="px-4 pb-2 text-xs text-destructive" role="alert">{problem}</p>}
      {removed && (
        <p className="truncate px-4 pb-2 text-xs text-muted-foreground" role="status">
          Removed “{removed.title}”.{" "}
          <button type="button" className="font-medium underline underline-offset-2 hover:text-foreground" onClick={() => { removed.undo(); setRemoved(null); }}>Undo</button>
        </p>
      )}
      {leftToday > 0 && (
        <footer className="flex h-11 items-center gap-1.5 border-t bg-muted/30 px-3">
          {ending ? (
            <>
              <BubbleButton primary onClick={() => { void endDay({ key, action: "move" }).catch((cause: unknown) => onProblem(errorText(cause))); setEnding(false); }}>Move {leftToday} to tomorrow</BubbleButton>
              <BubbleButton onClick={() => { void endDay({ key, action: "clear" }).catch((cause: unknown) => onProblem(errorText(cause))); setEnding(false); }}>Clear</BubbleButton>
              <span className="flex-1" />
              <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setEnding(false)}>Cancel</Button>
            </>
          ) : (
            <Button variant="ghost" size="sm" className="-ml-1.5 px-1.5 text-muted-foreground" onClick={() => setEnding(true)}>
              <MoonIcon aria-hidden />End the day · {leftToday} left
            </Button>
          )}
        </footer>
      )}
    </>
  );
}
