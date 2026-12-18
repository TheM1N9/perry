/**
 * One chat, laid out as T3 Code's ThreadDetailScreen: the messages (~/chats/feed.tsx) fill the screen, and the
 * composer floats over their end, riding the keyboard (KeyboardStickyView); the list keeps room for it and its end
 * above the keyboard. Scrolled up, a button over the composer brings the newest back, beside "Working for…" while
 * a reply runs. The screen opens over the tabs, so no tab bar is under the composer. What the reply waits on docks above
 * the composer as in T3 (~/chats/dock.tsx): an approval over it, a question in its place.
 *
 * As /chat/new it is New chat, which the app opens on: the question (~/chats/new-chat.tsx) in place of the messages.
 * Without a connection a message can still be written and sent; a line over the composer says it waits.
 */
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { AppState, Platform, useColorScheme, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { useKeyboardState, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { FadeInDown, FadeOut, useAnimatedReaction, useDerivedValue, useReducedMotion, useSharedValue } from "react-native-reanimated";
import { useConvex, useMutation, useOptionalQuery, usePaginatedQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errorText } from "@/lib/format";
import type { ChatAgent, Work } from "@/convex/dashboard";
import { cachedChat } from "~/chats/cache";
import { ChatHeader, ChatOptions, useMoving } from "~/chats/chat-header";
import { Composer, type ComposerModel } from "~/chats/composer";
import { ApprovalDock, QuestionDock, useChatRequests, useUserInputMotion } from "~/chats/dock";
import { ChatFeed, type Entry, type Server } from "~/chats/feed";
import type { ChatFile } from "~/media/reply";
import { COMPOSER_OVERLAYS, ComposerDock, useScrollToEnd, type FeedListRef } from "~/chats/feed-list";
import { heldDraft, keepDraft, readDraft, type Draft } from "~/chats/drafts";
import { useKeptMessages, useOpenedChat } from "~/chats/kept-messages";
import { ComposerLine, NewChatHeader, Question, QUESTION_GAP, WhereItRuns, WhichProject } from "~/chats/new-chat";
import { NoEngineNotice } from "~/chats/no-engine";
import { outboxFor, useOutbox } from "~/chats/outbox";
import { levelName, modelName, sentNewChat, takeBack, useChatPicks } from "~/chats/picks";
import { useNewChatProject, useProjects } from "~/chats/projects";
import { SettledLine } from "~/chats/settle";
import { holdChat, knownTitle, releaseChat } from "~/chats/warm";
import { hasFold, took } from "~/chats/work";
import type { Outcome } from "~/needs-you/decide";
import type { Connection } from "~/perry/connection";
import { usePerry } from "~/perry/provider";
import { useComposerBottomInset } from "~/t3/components/ComposerSurface";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText } from "~/t3/components/ui/AppText";
import { ComposerErrorNotice } from "~/t3/features/threads/ComposerErrorNotice";
import { FLOATING_WORKING_CONTROL_COVERAGE, FloatingWorkingControl } from "~/t3/features/threads/floating-working-control";
import { derivePendingUserInputMaxHeight } from "~/t3/features/threads/pendingUserInputLayout";
import { ReadOnlyComposerBar } from "~/t3/features/threads/ReadOnlyComposerBar";
import { useVisibleSecondClock } from "~/t3/features/threads/use-visible-second-clock";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { ConnectionBanner, Empty } from "~/ui";
import { haptic } from "~/ui/haptic";

export { ScreenError as ErrorBoundary } from "~/ui";

type ChatId = Id<"conversations">;

/** The dashboard's page size, so the client keeps the same small first page for a quick return (client/recent-chat.ts). */
const PAGE = 50;
/** The feed's last row keeps this gap above the composer (T3's FEED_END_GAP). */
const FEED_END_GAP = 12;
/** A reply that has ended stays up at most this long while its saved copy comes: a run can end without one (a memory checkpoint). */
const LANDING_MS = 2_000;

/** Without a connection, over the composer: what is wrong, and that a message sent now still goes. */
function waitingLine(connection: Connection): string | null {
  switch (connection.status) {
    case "offline": return connection.cause === "phone" ? "Offline. Sends when you're back." : "Can't reach Perry. Sends when it's back.";
    case "restarting": return "Perry is restarting. Sends when it's back.";
    default: return null;
  }
}

/** The docked cards' widest, as the composer's (composer.tsx). */
const CONTENT_MAX_WIDTH = 720;

export default function Thread() {
  // `approval`, `question`: what a notification opened the chat for (src/push/payload.ts). `from`: the Board, its work, or the Library.
  const { id: param, approval: focusApproval, question: focusQuestion, from, opening } = useLocalSearchParams<{ id: string; approval?: string; question?: string; from?: string; opening?: string }>();
  const fresh = param === "new";
  const { session, connection } = usePerry();
  const server: Server = useMemo(() => ({ url: session!.server.url, key: session!.server.key }), [session]);
  const { key } = server;
  const { serverId } = session!.server;
  const client = useConvex();
  const router = useRouter();
  const theme = useUniwindTheme();
  const colorScheme = useColorScheme() === "dark" ? "dark" : "light";
  const outbox = outboxFor(session!.server, client);
  const outgoing = useOutbox(outbox);
  // A new chat's first message makes it: then this screen becomes that chat.
  const [made, setMade] = useState<{ requestId: string; id?: ChatId } | null>(null);
  const id = (fresh ? made?.id : param) as ChatId | undefined;
  // Known at once, as the message goes from the outbox once any screen lists it.
  const madeId = made ? made.id ?? outgoing.find((item) => item.requestId === made.requestId)?.chatId ?? undefined : undefined;
  if (made && madeId && !made.id) setMade({ ...made, id: madeId });
  // The screen stays, its messages and composer with it, and only its address changes, so nothing blinks. Only while
  // it is what shows: the parameters set are those of the screen in front.
  const focused = useIsFocused();
  useEffect(() => {
    if (fresh && focused && madeId) router.setParams({ id: madeId, opening: undefined });
  }, [fresh, focused, madeId, router]);
  const madeHere = made?.id !== undefined && id === made.id;
  /** The messages and the composer are this chat's as long as this stays the same. */
  const screenKey = madeHere ? "new" : id ?? param;

  // Held in memory once opened (warm.ts), so coming back to it shows it at once; the top of Chats is held already.
  useEffect(() => { if (id) holdChat(client, key, id); }, [client, key, id]);
  const args = id ? { key, id } : "skip" as const;
  const chat = useQuery(api.dashboard.getChat, args);
  // Before Perry has answered, or without a connection: its title, and whether it is the owner's own to write in.
  const kept = useMemo(() => param === "new" ? undefined : cachedChat(serverId, param), [serverId, param]);
  const writable = fresh ? !made : Boolean(chat) || (chat === undefined && Boolean(kept && !kept.label?.endsWith("read only")));
  // A deleted chat is let go of, not kept asking.
  useEffect(() => { if (id && chat === null) releaseChat(client, id); }, [client, id, chat]);
  const keptMessages = useKeptMessages(serverId, key, id);
  useOpenedChat(id, Boolean(chat));
  const { results, status, loadMore } = usePaginatedQuery(api.dashboard.getChatMessages, id ? { key, id } : "skip", { initialNumItems: PAGE });
  // Asked beside the chat, not after it. A chat that isn't there makes this read fail, which shows nothing more: the
  // hook has run before anything throws, so catching keeps the hooks' order (as board/count.ts does).
  let runs: Work[] | undefined;
  try { runs = useOptionalQuery(api.dashboard.getChatRuns, id && chat !== null ? { key, id } : "skip").value; } catch { runs = undefined; }
  // The agents it started, each a row of its own where it was started. Missing from an older Perry: none.
  let agents: ChatAgent[] | undefined;
  try { agents = useOptionalQuery(api.dashboard.getChatAgents, id && chat !== null ? { key, id } : "skip").value; } catch { agents = undefined; }
  // The files on the computer its replies can show (Perry's own media among their words); an older Perry has none to give.
  let chatFiles: ChatFile[] | undefined;
  try { chatFiles = useOptionalQuery(api.dashboard.getChatFiles, id && chat ? { key, id } : "skip", { missingOk: true }).value; } catch { chatFiles = undefined; }
  const stopChat = useMutation(api.dashboard.stopChat);
  const readOnly = Boolean(chat?.contact);
  // What this screen answered, so its own answer isn't reported as answered elsewhere (it lives as long as the screen).
  const [answeredHere, setAnsweredHere] = useState<ReadonlySet<string>>(() => new Set());
  const answering = useCallback((requestId: string) => setAnsweredHere((before) => before.has(requestId) ? before : new Set(before).add(requestId)), []);
  const requests = useChatRequests({ id: chat && !readOnly ? id : undefined, key, task: Boolean(chat?.taskPlan), focus: { approval: focusApproval || undefined, question: focusQuestion || undefined }, answeredHere });
  const approval = requests.approvals[0] ?? null;
  const asked = requests.asked;
  const waitsOnYou = approval !== null || asked !== null;
  const markSeen = useMutation(api.dashboard.markChatSeen);

  // As the dashboard orders them: what is saved, then what is on its way, each oldest first.
  const said = status === "LoadingFirstPage" ? keptMessages : results;
  const messages = useMemo(() => [...said].sort((a, b) => Number(Boolean(a.pending)) - Number(Boolean(b.pending)) || a.createdAt - b.createdAt), [said]);
  const listed = useMemo(() => new Set(messages.flatMap((message) => message.attachmentKey ? [message.attachmentKey] : [])), [messages]);
  // Kept while nothing in them changes, so the feed's entries (and every row) aren't made again on each render.
  const madeRequest = made?.requestId;
  const mine = useMemo(() => outgoing.filter((item) => fresh ? item.requestId === madeRequest : item.chatId === id), [outgoing, fresh, madeRequest, id]);
  // Once the chat lists a message this phone sent, its own copy goes: shown once, never twice (E23).
  useEffect(() => {
    for (const item of mine) if (listed.has(item.requestId)) outbox.listed(item.requestId);
  }, [mine, listed, outbox]);

  // An open chat is seen, and each reply that lands while it is open and on screen: not while another chat covers
  // it, and again when it is uncovered.
  const isRunning = Boolean(chat?.isRunning);
  const hasChat = Boolean(chat);
  useEffect(() => {
    if (!id || !hasChat || isRunning || !focused) return;
    const mark = () => { if (AppState.currentState === "active") void markSeen({ key, id }).catch(() => {}); };
    mark();
    const subscription = AppState.addEventListener("change", mark);
    return () => subscription.remove();
  }, [id, hasChat, isRunning, focused, key, markSeen]);

  const sending = useMemo(() => mine.filter((item) => !listed.has(item.requestId)), [mine, listed]);
  const replying = Boolean(chat?.isRunning && !chat.waiting);
  const works = useMemo(() => new Map<string, Work>((runs ?? []).map((run) => [run.runId as string, run])), [runs]);
  const runningSince = runs?.findLast((run) => run.status === "running")?.startedAt;

  // The chat says the reply has ended a moment before its messages hold it (each is a read of its own): until they
  // do, what was written stays up, so it doesn't blink out and come back.
  // `first`: the first run seen on this screen; `since`: the one that runs, or ran last.
  const [ran, setRan] = useState<{ id: ChatId; first: number; since: number } | null>(null);
  if (replying && id && runningSince !== undefined && (ran?.id !== id || ran.since !== runningSince)) setRan({ id, first: ran?.id === id ? ran.first : runningSince, since: runningSince });
  const run = ran && ran.id === id ? ran : undefined;
  // A job's result can be saved meanwhile: it is of no run, and not what was being written.
  const lastReply = run && messages.findLast((message) => message.role === "assistant" && message.runId && !message.pending && message.createdAt >= run.first);
  const landing = !replying && run !== undefined && !(lastReply && lastReply.createdAt >= run.since) && Boolean(chat && !chat.waiting && !chat.lastError);
  useEffect(() => {
    if (!landing) return;
    const timer = setTimeout(() => setRan(null), LANDING_MS);
    return () => clearTimeout(timer);
  }, [landing]);
  const live = replying || landing;
  const since = runningSince ?? run?.since;
  const firstRun = run?.first;
  const lastReplyId = lastReply?.id;

  // A reply that lands while the chat is open gets a light tap, and one that ends in an error a heavier one.
  const wasReplying = useRef(replying);
  useEffect(() => {
    if (wasReplying.current && !replying) (chat?.lastError ? haptic.error : haptic.light)();
    wasReplying.current = replying;
  }, [replying, chat?.lastError]);

  // Oldest first: each finished run's fold above its first reply; what waits behind the reply, or joins it, after it.
  const entries = useMemo((): Entry[] => {
    const list: Entry[] = [];
    const later: Entry[] = [];
    const lastOfRun = new Map<string, string>();
    for (const message of messages) if (message.runId) lastOfRun.set(message.runId, message.id);
    const folded = new Set<string>();
    // A reply that runs goes on from what is saved last when that is of a run still going; else it answers a message on
    // its way, which goes above it whatever its stage says: the one not waiting in the queue, or the first of those.
    const saved = messages.findLast((message) => !message.pending);
    const goesOn = saved !== undefined && (runs ? saved.runId !== undefined && works.get(saved.runId)?.status === "running" : saved.role === "user");
    const asking = goesOn ? [] : messages.filter((message) => message.pending && message.role === "user");
    const answered = asking.find((message) => !message.queued && !message.steer) ?? asking.find((message) => message.queued?.now) ?? asking[0];
    // Oldest first, each above the first reply saved after it started (the reply of the turn that started it); one
    // started in the reply going on, above that.
    // Only those of the messages loaded: one from an earlier page shows once that page is in.
    const loadedFrom = messages[0]?.createdAt ?? Infinity;
    const launched = (agents ?? []).filter((agent) => agent.startedAt >= loadedFrom).sort((a, b) => a.startedAt - b.startedAt);
    const placeAgents = (until: number) => {
      while (launched.length && launched[0]!.startedAt <= until) {
        const agent = launched.shift()!;
        list.push({ kind: "agent", key: `agent:${agent.id}`, agent });
      }
    };
    for (const message of messages) {
      const behind = live && message !== answered && message.pending && (message.queued || message.steer?.status === "late");
      const runId = message.role === "assistant" ? message.runId : undefined;
      const work = runId ? works.get(runId) : undefined;
      if (runId && !folded.has(runId) && hasFold(work)) {
        folded.add(runId);
        list.push({ kind: "work", key: `work:${runId}`, work });
      }
      if (message.role === "assistant" && !message.pending) placeAgents(message.createdAt);
      const terminal = !message.runId || lastOfRun.get(message.runId) === message.id;
      // One of this phone's keeps its place as the chat's own copy takes over.
      (behind ? later : list).push({ kind: "message", key: message.role === "user" && message.attachmentKey ? `sent:${message.attachmentKey}` : message.id, message, terminal, still: firstRun !== undefined && message.createdAt >= firstRun });
      if (message.failure && message.runId && lastOfRun.get(message.runId) === message.id) list.push({ kind: "failure", key: `failure:${message.id}`, failure: message.failure });
    }
    // The chat's last error, unless a message already shows it: its own run's, or (a reply stopped after a steer
    // joined it, two runs ending as one) the same words just above.
    const shown = list.at(-1);
    const repeated = shown?.kind === "failure" && shown.failure.error === chat?.lastError;
    // Those its reply going on (or a turn that failed before replying) started, above it.
    placeAgents(Infinity);
    if (chat?.lastError && !chat.isRunning && !repeated && !messages.some((message) => message.failure && message.runId === chat.lastErrorRunId)) {
      list.push({ kind: "failure", key: `failure:${chat.lastErrorRunId ?? "last"}`, failure: { error: chat.lastError, errorCode: chat.lastErrorCode } });
    }
    for (const item of sending) (item.duringReply && live ? later : list).push({ kind: "outgoing", key: `sent:${item.requestId}`, outgoing: item });
    // Once what is saved is here: what is being written comes after the last of it.
    if (live && id && status !== "LoadingFirstPage") list.push({ kind: "live", key: `live:${id}`, id, ...(lastReplyId ? { after: lastReplyId } : {}), ...(since !== undefined ? { since } : {}) });
    return [...list, ...later];
  }, [messages, sending, live, chat, id, runs, works, since, firstRun, lastReplyId, status, agents]);
  // An entry that says what it said last time is last time's object, so its memoized row isn't drawn again (T3 Code
  // #9688): the chat's own answer changes far more often than most of its rows. Holds only the entries now shown.
  // When every entry is last time's, in the same order, the list is last time's too.
  const shownEntries = useRef<{ list: Entry[]; byKey: Map<string, Entry> }>({ list: [], byKey: new Map() });
  const stableEntries = useMemo(() => {
    const before = shownEntries.current;
    const next = entries.map((entry) => {
      const old = before.byKey.get(entry.key);
      return old && sameEntry(old, entry) ? old : entry;
    });
    if (next.length === before.list.length && next.every((entry, index) => entry === before.list[index])) return before.list;
    shownEntries.current = { list: next, byKey: new Map(next.map((entry) => [entry.key, entry])) };
    return next;
  }, [entries]);

  // --- The list -------------------------------------------------------------------------------------------------
  const listRef = useRef<FeedListRef>(null);
  const { freeze, scrollMessageToEnd } = useScrollToEnd({ listRef });
  const reduceMotion = useReducedMotion();
  const [atEnd, setAtEnd] = useState(true);
  // One request per page: the list can report its start more than once before the page arrives.
  const askedAt = useRef(-1);
  const older = useCallback(() => {
    if (status !== "CanLoadMore" || askedAt.current === results.length) return;
    askedAt.current = results.length;
    loadMore(PAGE);
  }, [status, results.length, loadMore]);
  // A finished page re-arms it: a page whose messages are all left out (a task's prompts) adds no row, and must not
  // stop the next one.
  useEffect(() => {
    if (status !== "LoadingMore") askedAt.current = -1;
  }, [status]);
  const header = status === "LoadingMore" ? "Loading earlier messages…" : status === "Exhausted" && messages.length > PAGE ? "The start of this chat" : null;

  // The composer's measured height is the list's end inset, plus a gap, or the working capsule's room (T3).
  const composerBottomInset = useComposerBottomInset();
  const contentInsetEndAdjustment = useSharedValue(160);
  const overlayHeight = useRef(0);
  /** The overlay's height and the gap above it; the list's end inset adds a rising question card's (T3). */
  const overlayInset = useSharedValue(160);
  // T3 shows no working status while the reply waits for an answer.
  const showWorking = replying && !atEnd && !waitsOnYou;
  const endGap = showWorking ? FLOATING_WORKING_CONTROL_COVERAGE : FEED_END_GAP;
  const onOverlayLayout = (event: LayoutChangeEvent) => {
    overlayHeight.current = event.nativeEvent.layout.height;
    overlayInset.set(overlayHeight.current + endGap);
  };
  useEffect(() => {
    if (overlayHeight.current) overlayInset.set(overlayHeight.current + endGap);
  }, [endGap, overlayInset]);

  // --- What the reply waits on, docked as T3's thread screen docks it ---------------------------------------------
  // The question card reads the keyboard on the UI thread, in the frame the composer's dock moves, so it never
  // crosses the top of the screen. The screen is laid out below the header, so its own height is the room.
  const { height: keyboardTranslation } = useReanimatedKeyboardAnimation();
  const windowHeight = useWindowDimensions().height;
  const [screenHeight, setScreenHeight] = useState<number | null>(null);
  const onScreenLayout = (event: LayoutChangeEvent) => {
    const height = Math.round(event.nativeEvent.layout.height);
    setScreenHeight((current) => current !== null && Math.abs(current - height) <= 1 ? current : height);
  };
  const screenAreaHeight = screenHeight ?? windowHeight;
  const pendingUserInputMaxHeight = useDerivedValue(() => derivePendingUserInputMaxHeight({
    windowHeight: screenAreaHeight, keyboardHeight: -keyboardTranslation.value, navigationHeaderHeight: 0, composerOverlapHeight: composerBottomInset,
  }));
  // An approval sits above the composer, so it gives up the composer's height; within that, only its details scroll.
  const composerHeight = useSharedValue(0);
  const approvalMaxHeight = useDerivedValue(() => derivePendingUserInputMaxHeight({
    windowHeight: screenAreaHeight, keyboardHeight: -keyboardTranslation.value, navigationHeaderHeight: 0, composerOverlapHeight: composerHeight.value,
  }));
  const userInput = useUserInputMotion(asked?.id ?? null);
  // On iOS the question card rises over the list: the list's end and the floating control make room for it.
  const userInputCoverageApplies = Platform.OS === "ios" && asked !== null;
  const userInputPanelsTop = useSharedValue(0);
  const userInputCardTop = useSharedValue(0);
  useAnimatedReaction(
    () => overlayInset.value + (userInputCoverageApplies ? userInput.insetProgress.value * userInput.cardCoverage.value : 0),
    (value) => { contentInsetEndAdjustment.set(value); },
    [userInputCoverageApplies],
  );
  const floatingControlLift = useDerivedValue(
    () => userInputCoverageApplies ? Math.max(0, userInput.cardProgress.value * userInput.cardCoverage.value - userInputPanelsTop.value - userInputCardTop.value) : 0,
    [userInputCoverageApplies],
  );
  // What an answer led to, when it needs saying: it failed (the card stays), or it came too late.
  const [notice, setNotice] = useState<string | null>(null);
  const clearFocus = useCallback(() => { router.setParams({ approval: undefined, question: undefined }); }, [router]);
  // And while it is sent, and for a moment once it went through: "Sending your answer…", then what it did.
  const [answerLine, setAnswerLine] = useState<string | null>(null);
  useEffect(() => {
    if (answerLine === null || answerLine.endsWith("…")) return;
    const timer = setTimeout(() => setAnswerLine(null), 2500);
    return () => clearTimeout(timer);
  }, [answerLine]);
  const onApprovalOutcome = useCallback((outcome: Outcome) => {
    setNotice(outcome.tone === "warning" ? outcome.text : null);
    setAnswerLine(outcome.tone === "warning" ? null : outcome.text);
    if (outcome.about) clearFocus();
  }, [clearFocus]);
  const shownNotice = notice ?? requests.settled;
  const dismissNotice = () => { setNotice(null); if (requests.settled) clearFocus(); };

  const toLatest = useCallback(() => {
    haptic.select();
    void scrollMessageToEnd({ animated: !reduceMotion, closeKeyboard: false }).catch(() => { freeze.set(false); });
  }, [scrollMessageToEnd, freeze, reduceMotion]);

  const busy = sending.some((item) => item.stage === "creating" || item.stage === "uploading" || item.stage === "sending");
  const offline = connection.status !== "online";

  // --- The model, thinking, access and computer, and what New chat shows --------------------------------------------
  const sent = id ? outbox.picksOf(id) : mine[0]?.picks;
  const projects = useProjects(session!.server);
  const newIn = useNewChatProject(serverId, projects);
  // The open chat's project: as Perry has it, else as its first message or the kept list says.
  const inId = chat ? chat.project?.id : sent?.projectId ?? kept?.projectId;
  const project = chat?.project ?? (inId ? projects?.find((item) => item.id === inId) : undefined);
  const [moveTo, moved] = useMoving(session!.server, id, project);
  const settings = useChatPicks(session!.server, id, chat, sent, id || made ? undefined : newIn?.id);
  // While a new chat is being made its settings are on their way with its message.
  const openSettings = useCallback(() => router.push({ pathname: "/chat-settings", params: { chat: id ?? "new" } }), [router, id]);
  const { engine, model, level, picks } = settings;
  const shownModel = model ? modelName(model) : undefined;
  const shownLevel = level ? levelName(level) : undefined;
  const offersModels = settings.models.length > 0 && (fresh || Boolean(chat));
  const composerModel = useMemo((): ComposerModel | null => offersModels ? { ...(engine ? { engine } : {}), name: shownModel ?? "Choose a model", ...(shownLevel ? { level: shownLevel } : {}) } : null, [offersModels, engine, shownModel, shownLevel]);
  // Perry never picks an engine for the owner: without one, sending asks for a model first.
  // So does one picked before whose engine has signed out since, or runs on no computer that is there.
  const needsModel = fresh && offersModels && !(engine && model && settings.models.some((option) => option.id === model.id && option.engine === model.engine));
  const latestPicks = useRef(picks);
  useEffect(() => { latestPicks.current = picks; });

  const send = useCallback((text: string, files: Parameters<typeof outbox.send>[0]["files"]) => {
    if (!fresh && !id) return false;
    if (needsModel) { openSettings(); return false; }
    const requestId = outbox.send({ chatId: id ?? null, text, files, duringReply: replying, ...(fresh ? { picks: latestPicks.current } : {}) });
    if (fresh) { setMade({ requestId }); sentNewChat(serverId, latestPicks.current); }
    void scrollMessageToEnd({ animated: !reduceMotion, closeKeyboard: false }).catch(() => { freeze.set(false); });
    return true;
  }, [fresh, id, needsModel, openSettings, outbox, replying, serverId, scrollMessageToEnd, freeze, reduceMotion]);
  // Removing a new chat's failed first message frees the composer to try again; a chat that was made stays this one.
  const discard = useCallback((requestId: string) => {
    takeBack(serverId, outbox, requestId, true);
    setMade((current) => current?.requestId === requestId && !current.id ? null : current);
  }, [outbox, serverId]);
  // A starter goes in the box, under what is there, to be finished with the keyboard up: the composer opens again on it.
  const [started, setStarted] = useState(0);
  const start = useCallback((text: string) => {
    const draft = readDraft(serverId, "new");
    keepDraft(serverId, "new", { ...draft, text: draft.text.trim() ? `${draft.text.trimEnd()}\n${text}` : text });
    setStarted((count) => count + 1);
  }, [serverId]);
  // This chat opened again over itself has the same draft: back here, the composer opens again on what became of it.
  const draftKey = id ?? "new";
  const [again, setAgain] = useState(0);
  const left = useRef<{ key: string; draft: Draft | undefined } | null>(null);
  useEffect(() => {
    if (!focused) return;
    if (left.current?.key === draftKey && left.current.draft !== heldDraft(serverId, draftKey)) setAgain((count) => count + 1);
    return () => { left.current = { key: draftKey, draft: heldDraft(serverId, draftKey) }; };
  }, [focused, serverId, draftKey]);
  const [stopping, setStopping] = useState(false);
  const stop = useCallback(() => {
    if (!id || stopping) return;
    haptic.medium();
    setStopping(true);
    stopChat({ key, id }).catch((cause) => { setNotice(`Couldn't stop the reply: ${errorText(cause)}`); haptic.error(); }).finally(() => setStopping(false));
  }, [id, key, stopChat, stopping]);

  // Out of reach stays said while the next look connects, so the composer doesn't move twice.
  const [down, setDown] = useState<string | null>(null);
  const downNow = waitingLine(connection);
  if (downNow !== null && downNow !== down) setDown(downNow);
  if (downNow === null && connection.status !== "connecting" && down !== null) setDown(null);

  // The composer keeps its row of controls above the keyboard however little room there is; the question goes first.
  const keyboardHeight = useKeyboardState((state) => state.height);
  const [abovePx, setAbovePx] = useState(0);
  const composerRoom = screenAreaHeight - Math.max(keyboardHeight, composerBottomInset) - abovePx;
  const [composerPx, setComposerPx] = useState(0);
  const [questionPx, setQuestionPx] = useState(0);
  const asking = fresh && !made;
  /** What a notice at the top leaves for the question. */
  const [noticePx, setNoticePx] = useState(0);
  const questionArea = screenAreaHeight - noticePx;
  const tight = asking && questionPx > 0 && questionArea - composerPx - Math.max(0, keyboardHeight - composerBottomInset) - questionPx < 2 * QUESTION_GAP;
  const above = (
    <>
      {tight && (settings.computers.length || projects) ? (
        <ComposerLine>
          {projects ? <WhichProject serverId={serverId} projects={projects} project={newIn} /> : null}
          <WhereItRuns chat={settings} onOpen={openSettings} />
        </ComposerLine>
      ) : null}
      {down && (fresh || writable) ? (
        <ComposerLine>
          <View accessibilityRole="alert" testID="waiting-line" className="flex-row items-center gap-2 px-2">
            <SymbolView name="wifi.slash" size={15} tintColorClassName="accent-icon-muted" type="monochrome" />
            <AppText className="font-t3-medium text-sm text-foreground-muted">{down}</AppText>
          </View>
        </ComposerLine>
      ) : null}
    </>
  );

  const title = fresh ? "New chat" : chat?.title ?? (id ? knownTitle(client, id) : undefined) ?? kept?.title ?? "";
  // The bar's menu and line, the same while nothing in them changes: a new bar is set on the navigator each time.
  const screenColor = theme["--color-screen"];
  const line = [project?.name, settings.computers.length ? settings.computer?.name : undefined].filter(Boolean).join(" · ") || undefined;
  const menu = useMemo(
    () => id && chat ? <ChatOptions chatKey={key} id={id} chat={chat} busy={busy} projects={projects} offline={offline} inList={!from} onMoveTo={moveTo} /> : null,
    [key, id, chat, busy, projects, offline, from, moveTo],
  );
  const retrySend = useCallback((requestId: string) => outbox.retry(requestId), [outbox]);
  if (!fresh && chat === null) {
    return <View style={{ flex: 1, backgroundColor: theme["--color-screen"] }}>
      <ChatHeader title="Chat" background={screenColor} menu={null} />
      <Empty title="This chat isn't here" message="It may have been deleted, or not synced to this computer yet." />
    </View>;
  }

  const overlay = (
    <View onLayout={onOverlayLayout} className="w-full">
      <WorkingControl
        colorScheme={colorScheme}
        working={showWorking}
        since={runningSince}
        showScrollToEnd={!atEnd && entries.length > 0}
        scrollToEndLabel={replying ? "Jump to latest, Perry is working" : "Jump to latest"}
        onScrollToEnd={toLatest}
        lift={floatingControlLift}
      />
      {answerLine && !shownNotice ? (
        <Animated.View className="shrink-0 px-5 pb-2" entering={FadeInDown.duration(180)} exiting={FadeOut.duration(120)}>
          <AppText accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">{answerLine}</AppText>
        </Animated.View>
      ) : null}
      {shownNotice ? (
        <Animated.View className="shrink-0" entering={FadeInDown.duration(180)} exiting={FadeOut.duration(120)}>
          <ComposerErrorNotice message={shownNotice} onDismiss={dismissNotice} />
        </Animated.View>
      ) : null}
      {moved}
      {waitsOnYou ? (
        <Animated.View
          className="w-full shrink-0 gap-3 self-center px-4 pb-3"
          style={[{ maxWidth: CONTENT_MAX_WIDTH }, asked !== null ? { paddingBottom: composerBottomInset } : null]}
          onLayout={Platform.OS === "ios" ? (event) => userInputPanelsTop.set(event.nativeEvent.layout.y) : undefined}
          entering={FadeInDown.duration(220)}
          exiting={FadeOut.duration(140)}
        >
          {approval ? (
            // Capped at the room left above the composer: its details scroll, its buttons stay in view.
            <ApprovalDock key={approval.id} approvals={requests.approvals} offline={offline} maxHeight={approvalMaxHeight} onAnswering={answering} onOutcome={onApprovalOutcome} />
          ) : null}
          {asked ? (
            <QuestionDock asked={asked} onAnswering={answering} onAnswered={clearFocus} layout={{
              canOperateThread: !offline,
              maxHeight: pendingUserInputMaxHeight,
              collapsed: userInput.collapsed,
              onToggleCollapsed: userInput.onToggle,
              ...(chat?.isRunning ? { onStopThread: stop } : {}),
              cardProgress: userInput.cardProgress,
              cardCoverage: userInput.cardCoverage,
              ...(Platform.OS === "ios" ? { onLayout: (event: LayoutChangeEvent) => userInputCardTop.set(event.nativeEvent.layout.y) } : {}),
            }} />
          ) : null}
        </Animated.View>
      ) : null}
      {readOnly ? (
        <View className="px-[12px]" style={{ paddingTop: 6, paddingBottom: composerBottomInset + 6 }}>
          <ReadOnlyComposerBar>
            <View accessibilityRole="text" className="min-w-0 flex-1 gap-0.5 py-1.5 pe-2">
              <AppText className="font-t3-semibold text-sm text-foreground">Perry's chat with {chat!.contact!.name}{chat!.contact!.group ? " (a group)" : ""}</AppText>
              <AppText className="text-xs text-foreground-muted">Read only: what you write here would reach them. Ask in your own chat to tell them something.</AppText>
            </View>
          </ReadOnlyComposerBar>
        </View>
      ) : (
        // A question takes the composer's place; kept mounted, so what was typed stays (T3).
        <View style={asked ? { display: "none" } : undefined} onLayout={(event) => { composerHeight.set(event.nativeEvent.layout.height); if (fresh) setComposerPx(Math.round(event.nativeEvent.layout.height)); }}>
          {/* Its lines go over it here, not in it: it isn't drawn again for each word of a reply. */}
          <View className="w-full bg-screen" onLayout={(event) => setAbovePx(Math.round(event.nativeEvent.layout.height))}><View className="w-full self-center px-[12px]" style={{ maxWidth: CONTENT_MAX_WIDTH + 24 }}>{above}</View></View>
          <Composer key={`${screenKey}:${started}:${again}`} serverId={serverId} draftKey={draftKey} busy={busy} replying={replying} bottomInset={composerBottomInset} room={composerRoom}
            focusFirst={fresh && !again && (!opening || started > 0)} model={composerModel} onModel={openSettings}
            disabled={!writable} onSend={send} onStop={stop} stopping={stopping} />
        </View>
      )}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme["--color-screen"] }} onLayout={onScreenLayout}>
      {fresh ? <NewChatHeader chatKey={key} serverId={serverId} background={screenColor} /> : (
        <ChatHeader title={title} line={line} background={screenColor} menu={menu} />
      )}
      <View className="px-4" onLayout={(event) => { if (fresh) setNoticePx(Math.round(event.nativeEvent.layout.height)); }}>
        {/* What the line over the composer says is enough, unless there is something to do about it, or nothing to write in. */}
        {readOnly || !(fresh || writable) || connection.status === "outdated" || connection.status === "unauthorized" || (connection.status === "offline" && (connection.cause === "network" || connection.cause === "tailscale")) ? <ConnectionBanner /> : null}
        {asking && connection.status === "online" ? <NoEngineNotice serverKey={key} /> : null}
        {id && chat?.settledAt !== undefined ? <SettledLine id={id} title={title} settledAt={chat.settledAt} deletesAt={chat.deletesAt} offline={offline} /> : null}
      </View>
      <View style={{ flex: 1 }}>
        <ChatFeed listRef={listRef} chatKey={screenKey} entries={stableEntries} server={server} files={chatFiles} header={header}
          onRetry={retrySend} onDiscard={discard}
          onAtEndChange={setAtEnd} onStartReached={older} freeze={freeze}
          {...(COMPOSER_OVERLAYS ? { contentInsetEndAdjustment, keyboardOffset: composerBottomInset } : {})} />
        {/* Until a chat's first page comes (one held in memory comes at once), its layout shows with nothing in it. */}
        {asking ? (
          <Question chatKey={key} serverId={serverId} projects={projects} project={newIn} areaHeight={questionArea} composerHeight={composerHeight} keyboardOffset={composerBottomInset} hidden={tight} onStart={start} onHeight={setQuestionPx}>
            {projects && !newIn ? <WhichProject serverId={serverId} projects={projects} /> : null}
            {settings.computers.length ? <WhereItRuns chat={settings} onOpen={openSettings} /> : null}
          </Question>
        ) : null}
      </View>
      {COMPOSER_OVERLAYS ? (
        <ComposerDock offset={composerBottomInset}>
          {/* The fixed sticky host gives this bottom-anchored child a stable coordinate space (T3). */}
          <View pointerEvents="box-none" style={{ position: "absolute", bottom: 0, left: 0, right: 0, paddingTop: FLOATING_WORKING_CONTROL_COVERAGE }}>
            {overlay}
          </View>
        </ComposerDock>
      ) : overlay}
    </View>
  );
}

/** The same fields, each the same value or a plain object of the same values (a failure made afresh from the chat). */
function sameEntry(a: Entry, b: Entry): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((name) => Object.is(left[name], right[name]) || (name === "failure" && shallowEqual(left[name], right[name])));
}

function shallowEqual(a: unknown, b: unknown): boolean {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((name) => Object.is(left[name], right[name]));
}

/**
 * The capsule over the composer with "Working for 12s": the second clock is its own, so only it redraws each second,
 * not the whole chat screen, and it stops while the screen is covered or the app is away (T3 Code #15397, #20963).
 */
const WorkingControl = memo(function WorkingControl({ working, since, ...props }: Omit<ComponentProps<typeof FloatingWorkingControl>, "status"> & {
  working: boolean;
  /** When the reply started, by Perry's clock; unknown shows "Working". */
  since: number | undefined;
}) {
  const now = useVisibleSecondClock(working && since !== undefined);
  return <FloatingWorkingControl {...props} status={working ? { label: since !== undefined ? `Working for ${took(Math.max(0, now - since))}` : "Working" } : null} />;
});
