/**
 * The Chats tab: T3 Code's home list (src/t3/features/home/HomeScreen.tsx) over Perry's chats, as T3's
 * HomeRouteScreen feeds its HomeScreen. Pages and search (pages.ts), the list kept for offline (cache.ts), settling
 * with Undo (settle.tsx), states in words (status.tsx), unsent messages (outbox.ts); a new chat from the header on
 * iPhone and from T3's floating button on Android.
 */
import { Stack, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, View, type TextInputInstance } from "react-native";
import { useConvex, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { isRunnable } from "@/convex/lib/engines";
import { whyNotSettle } from "@/lib/settled";
import { readCachedChats, writeCachedChats, type CachedChat } from "~/chats/cache";
import type { ChatListItem } from "~/chats/contract";
import { chatLabel, when } from "~/chats/labels";
import { outboxFor, useOutbox } from "~/chats/outbox";
import { useChatPages } from "~/chats/pages";
import { settledCountName, useLiveMaybe, useSettleChat } from "~/chats/settle";
import { chatState, stateLabel, stateWords, useClock } from "~/chats/status";
import { usePerry } from "~/perry/provider";
import { AppActivityIndicator } from "~/t3/components/ui/AppActivityIndicator";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText } from "~/t3/components/ui/AppText";
import { EmptyState } from "~/t3/components/ui/EmptyState";
import { Notice as T3Notice } from "~/t3/components/ui/Notice";
import { SearchField } from "~/t3/components/ui/SearchField";
import { AndroidHomeFabLayout } from "~/t3/features/home/AndroidHomeFab";
import { deriveHomeEmptyState } from "~/t3/features/home/home-empty-state";
import { HomeScreen, type HomeListRow } from "~/t3/features/home/HomeScreen";
import { withThreadDismissal } from "~/t3/features/home/thread-dismissal";
import { ThreadUndoNotice } from "~/t3/features/home/ThreadUndoNotice";
import { ThreadListV2SectionLink, type ThreadRowSwipeAction } from "~/t3/features/threads/thread-list-v2-items";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { Button, ConnectionBanner, Notice } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

/** Typing pauses this long before the list is searched. */
const SEARCH_DELAY_MS = 300;

/**
 * While no engine can answer (none installed and signed in on a connected computer), said before a message goes
 * nowhere, as the dashboard says it above its composer. A phone doesn't install or sign in to engines (C3), so it
 * says where that is done: the Perry app on the computer, whose Settings → Engines does it with buttons.
 */
function NoEngineNotice({ serverKey }: { serverKey: string }) {
  const computers = useQuery(api.engines.list, { key: serverKey });
  if (!computers) return null;
  const ready = computers.some((computer) => computer.online && computer.engines.some((engine) => isRunnable(engine.kind) && engine.installed && engine.signedIn && engine.update?.need !== "required"));
  if (ready) return null;
  return <T3Notice icon="exclamationmark.triangle" message="Perry can't answer yet: no engine is installed and signed in on your computer. Open Perry on that computer and choose Settings → Engines to install and sign in to one." />;
}

/** T3's new-task button in the header (iPhone and the web; Android has the floating one). */
function NewChatButton({ disabled, onPress }: { disabled: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="New chat" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} hitSlop={8}
      className="min-h-[44px] min-w-[44px] items-center justify-center" style={({ pressed }) => ({ opacity: disabled ? 0.4 : pressed ? 0.6 : 1 })}>
      <SymbolView name="square.and.pencil" size={20} tintColorClassName="accent-primary" fallback={<AppText className="font-t3-medium text-primary">New</AppText>} />
    </Pressable>
  );
}

export default function Chats() {
  const { session, connection } = usePerry();
  const { key, serverId } = session!.server;
  const router = useRouter();
  const theme = useUniwindTheme();
  const searchRef = useRef<TextInputInstance>(null);
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  // Settled chats fold into their own screen; a search looks through them too (settle.tsx).
  const { chats, loadingFirst, loadingMore, done, error, loadMore, settledKnown } = useChatPages(key, search, search ? undefined : false);
  const settledCount = useLiveMaybe<number>(settledCountName, settledKnown ? { key } : null);
  const { settle, unsettle, undo, dismiss } = useSettleChat(key);
  // Messages that did not get to Perry, the app closed mid-send among them (E50): their chats say so.
  const outbox = outboxFor(session!.server, useConvex());
  const outgoing = useOutbox(outbox);
  const unsent = useMemo(() => new Set(outgoing.flatMap((item) => item.stage === "failed" && item.chatId ? [item.chatId as string] : [])), [outgoing]);
  // A new chat's first message that never made the chat has no row to show it in.
  const orphans = outgoing.filter((item) => item.stage === "failed" && !item.chatId);

  // The list as last seen, for a cold start without a connection (E49).
  const [cached, setCached] = useState<CachedChat[] | null>(null);
  useEffect(() => {
    let current = true;
    void readCachedChats(serverId).then((saved) => { if (current) setCached(saved); });
    return () => { current = false; };
  }, [serverId]);
  const firstPage = useMemo(() => search || loadingFirst ? null : chats.slice(0, 30).map((chat): CachedChat => ({
    id: chat.id, title: chat.title, lastMessageAt: chat.lastMessageAt, ...(chatLabel(chat) ? { label: chatLabel(chat) } : {}), ...(chat.unseen ? { unseen: true } : {}),
  })), [chats, search, loadingFirst]);
  const firstPageKey = firstPage ? JSON.stringify(firstPage) : null;
  useEffect(() => { if (firstPageKey) void writeCachedChats(serverId, JSON.parse(firstPageKey)); }, [serverId, firstPageKey]);

  const offline = connection.status !== "online" && connection.status !== "connecting";
  // Working chats say for how long: the clock ticks only while one is.
  const now = useClock(chats.some((chat) => chat.status === "running"));
  const showCached = Boolean(!search && cached?.length && chats.length === 0 && (offline || error));
  const newChatDisabled = showCached || offline;
  const openChat = (id: string) => router.push(`/chat/${id}`);

  // How often each chat has left the list: one that comes back (Undo, Settled, a new message) gets a fresh row even
  // where the list reuses the view it was dismissed in. Keyed on the chat, so it holds one number per chat.
  const [left, setLeft] = useState<Record<string, number>>({});
  const shownIds = useRef<ReadonlySet<string>>(new Set());
  const idsKey = chats.map((chat) => chat.id).join("\n");
  useEffect(() => {
    const ids = new Set(idsKey ? idsKey.split("\n") : []);
    const gone = [...shownIds.current].filter((id) => !ids.has(id));
    shownIds.current = ids;
    if (gone.length) setLeft((all) => ({ ...all, ...Object.fromEntries(gone.map((id) => [id, (all[id] ?? 0) + 1])) }));
  }, [idsKey]);
  // A swipe dismisses the row first (T3's withThreadDismissal), then settles; the row comes back if Perry refuses.
  const settleRow = (chat: ChatListItem) => void withThreadDismissal(chat.id, () => settle(chat), (ok) => ok);
  const unsettleRow = (chat: ChatListItem) => void withThreadDismissal(chat.id, () => unsettle(chat), (ok) => ok);

  const rows = (showCached ? cached! : chats).map((chat: ChatListItem | CachedChat): HomeListRow => {
    const full = "status" in chat ? chat : null;
    const label = full ? chatLabel(full) : (chat as CachedChat).label;
    const state = chatState(chat, unsent.has(chat.id));
    const time = when(chat.lastMessageAt);
    const settled = full?.settledAt !== undefined;
    const why = full && !settled ? whyNotSettle(full) : null;
    const swipeAction: ThreadRowSwipeAction | null = !full || showCached || !settledKnown || why ? null : settled
      ? { label: "Unsettle", icon: "arrow.uturn.backward", accessibilityLabel: `Unsettle ${chat.title}`, swipeHint: "Opens the chat. Swipe left to unsettle.", onPress: () => unsettleRow(full) }
      : { label: "Settle", icon: "checkmark", accessibilityLabel: `Settle ${chat.title}`, swipeHint: "Opens the chat. Swipe left to settle.", onPress: () => settleRow(full) };
    return {
      key: chat.id,
      threadKey: chat.id,
      testID: "chat-row",
      title: chat.title,
      naming: full?.naming,
      unread: Boolean(chat.unseen),
      status: state ? { kind: state.kind, word: stateLabel(state, now) } : null,
      timeLabel: time,
      label,
      pinned: full?.pinned,
      snippet: full?.snippet,
      searchQuery: search,
      // The chat's title first, then what it is and where it stands: what VoiceOver says, and what the checks read.
      accessibilityLabel: [chat.title, label, stateWords(state, now), time].filter(Boolean).join(", "),
      accessibilityHint: showCached ? "Opens when Perry is back." : swipeAction ? swipeAction.swipeHint : why ? `Opens the chat. It can't be settled now: ${why}` : "Opens the chat.",
      disabled: showCached,
      onPress: () => openChat(chat.id),
      swipeAction,
      resetKey: `${full?.settledAt ?? ""}:${left[chat.id] ?? 0}`,
    };
  });

  const emptyState = deriveHomeEmptyState({ offline, loading: loadingFirst, search, settledCount: settledCount.value ?? 0 });
  const header = (
    <View className="gap-3 px-4 pb-2 pt-2">
      <ConnectionBanner />
      {offline ? null : <NoEngineNotice serverKey={key} />}
      {showCached ? null : (
        <View className="flex-row">
          <SearchField inputRef={searchRef} autoFocus={false} accessibilityLabel="Search chats" clearAccessibilityLabel="Clear search" placeholder="Search" value={typed} onChangeText={setTyped} />
        </View>
      )}
      {showCached ? <T3Notice icon="wifi.slash" message="Perry isn't reachable. These are your chats as last seen; they open when Perry is back." /> : null}
      {error && !showCached ? <T3Notice tone="danger" message={error.message} /> : null}
      {orphans.map((item) => (
        <Notice key={item.requestId} message={`A new chat's first message wasn't sent${item.error ? `: ${item.error}` : "."} “${(item.text || item.files.map((file) => file.voice ? "Voice note" : file.name).join(", ")).slice(0, 80)}”`}>
          <View className="flex-row gap-2">
            <Button variant="secondary" label="Remove" onPress={() => outbox.discard(item.requestId)} />
            <Button label="Retry" disabled={offline} onPress={() => outbox.retry(item.requestId)} />
          </View>
        </Notice>
      ))}
    </View>
  );
  // Never a spinner without a connection: the kept list, or a plain offline state (deriveHomeEmptyState).
  const empty = error && !showCached && !offline ? null : (
    <View className="flex-1 items-center justify-center px-8 py-8">
      <View className="w-full max-w-[430px]">
        <EmptyState variant="plain" title={emptyState.title} detail={emptyState.detail} />
        {emptyState.loading ? (
          <View className="mt-4 items-center" accessible accessibilityRole="progressbar" accessibilityLabel={emptyState.title}>
            <AppActivityIndicator colorClassName="accent-icon-muted" />
          </View>
        ) : null}
      </View>
    </View>
  );
  const settledShown = done && !showCached && !search && Boolean(settledCount.value);
  const footer = loadingMore ? (
    <View className="items-center py-4"><AppActivityIndicator colorClassName="accent-icon-muted" accessibilityLabel="Loading more chats" /></View>
  ) : settledShown ? (
    <ThreadListV2SectionLink testID="settled-row" label={`Settled (${settledCount.value})`}
      accessibilityLabel={`Settled, ${settledCount.value} ${settledCount.value === 1 ? "chat" : "chats"}`} onPress={() => router.push("/settled")} />
  ) : null;

  return (
    <AndroidHomeFabLayout label="New chat" disabled={newChatDisabled} onStartNewTask={() => router.push("/chat/new")}>
      <Stack.Screen options={{ headerStyle: { backgroundColor: theme["--color-screen"] }, headerRight: Platform.OS === "android" ? undefined : () => <NewChatButton disabled={newChatDisabled} onPress={() => router.push("/chat/new")} /> }} />
      <HomeScreen rows={rows} header={header} footer={footer} empty={empty} extraData={now} onEndReached={() => { if (!showCached) loadMore(); }}>
        <ThreadUndoNotice notice={undo} onUndo={() => { if (undo) void unsettle(undo, true); }} onDismiss={dismiss} />
      </HomeScreen>
    </AndroidHomeFabLayout>
  );
}
