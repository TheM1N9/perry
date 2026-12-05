/**
 * One chat, laid out as T3 Code's ThreadDetailScreen: the messages (~/chats/feed.tsx) fill the screen, and the
 * composer floats over their end, riding the keyboard (KeyboardStickyView); the list keeps room for it and its end
 * above the keyboard. Scrolled up, a button over the composer brings the newest back, beside "Working for…" while
 * a reply runs. The screen opens over the tabs, so no tab bar is under the composer.
 */
import * as Haptics from "expo-haptics";
import { Stack, useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform, useColorScheme, View, type LayoutChangeEvent } from "react-native";
import { useReducedMotion, useSharedValue } from "react-native-reanimated";
import { useConvex, useMutation, useOptionalQuery, usePaginatedQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { Work } from "@/convex/dashboard";
import { Composer } from "~/chats/composer";
import { ChatFeed, type Entry, type Server } from "~/chats/feed";
import { COMPOSER_OVERLAYS, ComposerDock, useScrollToEnd, type FeedListRef } from "~/chats/feed-list";
import { outboxFor, useOutbox } from "~/chats/outbox";
import { SettleControl, SettledLine } from "~/chats/settle";
import { hasFold, took, useSecondClock } from "~/chats/work";
import { usePerry } from "~/perry/provider";
import { useComposerBottomInset } from "~/t3/components/ComposerSurface";
import { AppText } from "~/t3/components/ui/AppText";
import { FLOATING_WORKING_CONTROL_COVERAGE, FloatingWorkingControl } from "~/t3/features/threads/floating-working-control";
import { ReadOnlyComposerBar } from "~/t3/features/threads/ReadOnlyComposerBar";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { ConnectionBanner, Empty, Loading } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

type ChatId = Id<"conversations">;

/** The dashboard's page size, so the client keeps the same small first page for a quick return (client/recent-chat.ts). */
const PAGE = 50;
/** The feed's last row keeps this gap above the composer (T3's FEED_END_GAP). */
const FEED_END_GAP = 12;

export default function Thread() {
  const { id: param } = useLocalSearchParams<{ id: string }>();
  const fresh = param === "new";
  const { session, connection } = usePerry();
  const server: Server = useMemo(() => ({ url: session!.server.url, key: session!.server.key }), [session]);
  const { key } = server;
  const client = useConvex();
  const router = useRouter();
  const theme = useUniwindTheme();
  const colorScheme = useColorScheme() === "dark" ? "dark" : "light";
  const outbox = outboxFor(session!.server, client);
  const outgoing = useOutbox(outbox);
  // A new chat's first message makes it: then this screen becomes that chat.
  const [made, setMade] = useState<{ requestId: string; id?: ChatId } | null>(null);
  const id = (fresh ? made?.id : param) as ChatId | undefined;
  useEffect(() => {
    if (!fresh || !made) return;
    const chatId = outgoing.find((item) => item.requestId === made.requestId)?.chatId;
    if (chatId) router.replace(`/chat/${chatId}`);
  }, [fresh, made, outgoing, router]);

  const args = id ? { key, id } : "skip" as const;
  const chat = useQuery(api.dashboard.getChat, args);
  const { results, status, loadMore } = usePaginatedQuery(api.dashboard.getChatMessages, id ? { key, id } : "skip", { initialNumItems: PAGE });
  const runs = useOptionalQuery(api.dashboard.getChatRuns, id && chat ? { key, id } : "skip").value;
  const stopChat = useMutation(api.dashboard.stopChat);
  const markSeen = useMutation(api.dashboard.markChatSeen);

  // As the dashboard orders them: what is saved, then what is on its way, each oldest first.
  const messages = useMemo(() => [...results].sort((a, b) => Number(Boolean(a.pending)) - Number(Boolean(b.pending)) || a.createdAt - b.createdAt), [results]);
  const listed = useMemo(() => new Set(messages.flatMap((message) => message.attachmentKey ? [message.attachmentKey] : [])), [messages]);
  const mine = outgoing.filter((item) => fresh ? item.requestId === made?.requestId : item.chatId === id);
  // Once the chat lists a message this phone sent, its own copy goes: shown once, never twice (E23).
  useEffect(() => {
    for (const item of mine) if (listed.has(item.requestId)) outbox.discard(item.requestId);
  }, [mine, listed, outbox]);

  // An open chat is seen, and each reply that lands while it is open and on screen: not while another chat covers
  // it, and again when it is uncovered.
  const isRunning = Boolean(chat?.isRunning);
  const hasChat = Boolean(chat);
  const focused = useIsFocused();
  useEffect(() => {
    if (!id || !hasChat || isRunning || !focused) return;
    const mark = () => { if (AppState.currentState === "active") void markSeen({ key, id }).catch(() => {}); };
    mark();
    const subscription = AppState.addEventListener("change", mark);
    return () => subscription.remove();
  }, [id, hasChat, isRunning, focused, key, markSeen]);

  const sending = mine.filter((item) => !listed.has(item.requestId));
  const replying = Boolean(chat?.isRunning && !chat.waiting);
  const works = useMemo(() => new Map<string, Work>((runs ?? []).map((run) => [run.runId as string, run])), [runs]);
  const runningSince = runs?.findLast((run) => run.status === "running")?.startedAt;

  // A reply that lands while the chat is open gets a light tap (it is not when it ends in an error).
  const wasReplying = useRef(replying);
  useEffect(() => {
    if (wasReplying.current && !replying && !chat?.lastError && Platform.OS !== "web" && AppState.currentState === "active") {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
    }
    wasReplying.current = replying;
  }, [replying, chat?.lastError]);

  // Oldest first: each finished run's fold above its first reply; what waits behind the reply, or joins it, after it.
  const entries = useMemo((): Entry[] => {
    const list: Entry[] = [];
    const later: Entry[] = [];
    const lastOfRun = new Map<string, string>();
    for (const message of messages) if (message.runId) lastOfRun.set(message.runId, message.id);
    const folded = new Set<string>();
    for (const message of messages) {
      const behind = replying && message.pending && (message.queued || message.steer?.status === "pending" || message.steer?.status === "preparing");
      const runId = message.role === "assistant" ? message.runId : undefined;
      const work = runId ? works.get(runId) : undefined;
      if (runId && !folded.has(runId) && hasFold(work)) {
        folded.add(runId);
        list.push({ kind: "work", key: `work:${runId}`, work });
      }
      const terminal = !message.runId || lastOfRun.get(message.runId) === message.id;
      (behind ? later : list).push({ kind: "message", key: message.id, message, terminal });
      if (message.failure && message.runId && lastOfRun.get(message.runId) === message.id) list.push({ kind: "failure", key: `failure:${message.id}`, failure: message.failure });
    }
    // The chat's last error, unless a message already shows it: its own run's, or (a reply stopped after a steer
    // joined it, two runs ending as one) the same words just above.
    const shown = list.at(-1);
    const repeated = shown?.kind === "failure" && shown.failure.error === chat?.lastError;
    if (chat?.lastError && !chat.isRunning && !repeated && !messages.some((message) => message.failure && message.runId === chat.lastErrorRunId)) {
      list.push({ kind: "failure", key: `failure:${chat.lastErrorRunId ?? "last"}`, failure: { error: chat.lastError, errorCode: chat.lastErrorCode } });
    }
    for (const item of sending) (item.duringReply && replying ? later : list).push({ kind: "outgoing", key: `outgoing:${item.requestId}`, outgoing: item });
    if (replying && id) list.push({ kind: "live", key: `live:${id}`, id, ...(runningSince !== undefined ? { since: runningSince } : {}) });
    return [...list, ...later];
  }, [messages, sending, replying, chat, id, works, runningSince]);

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
  const showWorking = replying && !atEnd;
  const endGap = showWorking ? FLOATING_WORKING_CONTROL_COVERAGE : FEED_END_GAP;
  const onOverlayLayout = (event: LayoutChangeEvent) => {
    overlayHeight.current = event.nativeEvent.layout.height;
    contentInsetEndAdjustment.set(overlayHeight.current + endGap);
  };
  useEffect(() => {
    if (overlayHeight.current) contentInsetEndAdjustment.set(overlayHeight.current + endGap);
  }, [endGap, contentInsetEndAdjustment]);

  const toLatest = useCallback(() => {
    if (Platform.OS !== "web") void Haptics.selectionAsync().catch(() => undefined);
    void scrollMessageToEnd({ animated: !reduceMotion, closeKeyboard: false }).catch(() => { freeze.set(false); });
  }, [scrollMessageToEnd, freeze, reduceMotion]);

  const busy = sending.some((item) => item.stage === "creating" || item.stage === "uploading" || item.stage === "sending");
  const offline = connection.status !== "online";
  const readOnly = Boolean(chat?.contact);

  const send = useCallback((text: string, files: Parameters<typeof outbox.send>[0]["files"]) => {
    if (!fresh && !id) return;
    const requestId = outbox.send({ chatId: id ?? null, text, files, duringReply: replying });
    if (fresh) setMade({ requestId });
    void scrollMessageToEnd({ animated: !reduceMotion, closeKeyboard: false }).catch(() => { freeze.set(false); });
  }, [fresh, id, outbox, replying, scrollMessageToEnd, freeze, reduceMotion]);
  // Removing a new chat's failed first message (it never became a chat) frees the composer to try again.
  const discard = useCallback((requestId: string) => {
    outbox.discard(requestId);
    setMade((current) => current?.requestId === requestId ? null : current);
  }, [outbox]);
  const stop = useCallback(() => { if (id) void stopChat({ key, id }).catch(() => {}); }, [id, key, stopChat]);

  const now = useSecondClock(showWorking);
  const title = fresh ? "New chat" : chat?.title ?? "";
  if (!fresh && chat === null) {
    return <View style={{ flex: 1, backgroundColor: theme["--color-screen"] }}>
      <Stack.Screen options={{ title: "Chat" }} />
      <Empty title="This chat isn't here" message="It may have been deleted, or not synced to this computer yet." />
    </View>;
  }

  const overlay = (
    <View onLayout={onOverlayLayout} className="w-full">
      <FloatingWorkingControl
        colorScheme={colorScheme}
        status={showWorking ? { label: runningSince !== undefined ? `Working for ${took(Math.max(0, now - runningSince))}` : "Working" } : null}
        showScrollToEnd={!atEnd && entries.length > 0}
        scrollToEndLabel={replying ? "Jump to latest, Perry is working" : "Jump to latest"}
        onScrollToEnd={toLatest}
      />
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
        <Composer key={id ?? param} draftKey={id ?? "new"} busy={busy} replying={replying} bottomInset={composerBottomInset}
          disabled={offline || (!fresh && !chat) || Boolean(fresh && made)} onSend={send} onStop={stop} />
      )}
    </View>
  );

  const empty = entries.length === 0;
  return (
    <View style={{ flex: 1, backgroundColor: theme["--color-screen"] }}>
      <Stack.Screen options={{ title, headerBackTitle: "Chats", headerStyle: { backgroundColor: theme["--color-screen"] }, ...(id && chat ? { headerRight: () => <SettleControl id={id} title={title} settled={chat.settledAt !== undefined} running={chat.isRunning} offline={offline} /> } : {}) }} />
      <View className="px-4"><ConnectionBanner />{id && chat?.settledAt !== undefined ? <SettledLine id={id} title={title} settledAt={chat.settledAt} deletesAt={chat.deletesAt} offline={offline} /> : null}</View>
      <View style={{ flex: 1 }}>
        <ChatFeed listRef={listRef} chatKey={id ?? param} entries={entries} server={server} header={header}
          onRetry={(requestId) => outbox.retry(requestId)} onDiscard={discard}
          onAtEndChange={setAtEnd} onStartReached={older} freeze={freeze}
          {...(COMPOSER_OVERLAYS ? { contentInsetEndAdjustment, keyboardOffset: composerBottomInset } : {})} />
        {empty ? (
          <View pointerEvents="none" style={{ position: "absolute", inset: 0, paddingBottom: COMPOSER_OVERLAYS ? 160 : 0 }}>
            {fresh && !made ? <Empty title="New chat" message="What would you like to get done?" />
              : status === "LoadingFirstPage" && id ? <Loading label="Loading the conversation" /> : null}
          </View>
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
