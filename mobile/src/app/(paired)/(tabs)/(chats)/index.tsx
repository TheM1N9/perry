/**
 * The Chats tab: T3 Code's home list (src/t3/features/home/HomeScreen.tsx) over Perry's chats, as T3's
 * HomeRouteScreen feeds its HomeScreen. Pages and search (pages.ts), the list as last seen painted at once and kept
 * for offline (cache.ts), settling with Undo (settle.tsx), states in words with what waits on the owner (status.tsx),
 * unsent messages (outbox.ts); what needs the owner in a banner on top. Only the owner's own chats: a schedule's are
 * on the Board. T3's header: Perry's name at the leading edge (Perry's status in its place when something is wrong),
 * search behind a round magnifier and the Settings gear at the trailing edge; on iPhone they are native bar items
 * over T3's glass header and search opens in the bar, as T3's does. A new chat from the round pencil beside T3's tab
 * bar on iOS 26 (the tab layout's), from the header before it, and from T3's floating button on Android.
 */
import { Stack, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, View, type TextInputInstance } from "react-native";
import type { SearchBarCommands } from "react-native-screens";
import { useConvex, useOptionalQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { isRunnable } from "@/convex/lib/engines";
import { whyNotSettle } from "@/lib/settled";
import { readCachedChats, writeCachedChats, type CachedChat } from "~/chats/cache";
import type { ChatListItem } from "~/chats/contract";
import { chatLabel, chatLabelIcon, when } from "~/chats/labels";
import { outboxFor, useOutbox } from "~/chats/outbox";
import { useChatPages } from "~/chats/pages";
import { settledCountName, useLiveMaybe, useSettleChat } from "~/chats/settle";
import { chatState, stateLabel, stateWords, type Waiting } from "~/chats/status";
import { rememberTitle } from "~/chats/warm";
import { APPROVAL_ASKS } from "~/needs-you/approvals";
import type { Connection } from "~/perry/connection";
import { usePerry } from "~/perry/provider";
import { useWarmUp } from "~/perry/warm-up";
import { HeaderRoundButton, SettingsButton } from "~/settings/button";
import { CompactBrandTitle } from "~/t3/components/CompactBrandTitle";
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
import { WorkspaceConnectionTitle } from "~/t3/features/home/WorkspaceConnectionTitle";
import { ThreadListV2SectionLink, type ThreadRowSwipeAction } from "~/t3/features/threads/thread-list-v2-items";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "~/t3/native/native-glass";
import { Button, ConnectionBanner, Notice } from "~/ui";
import { ProgressLine } from "~/ui/progress-line";
import { useSteady } from "~/ui/steady";

export { ScreenError as ErrorBoundary } from "~/ui";

/** Typing pauses this long before the list is searched. */
const SEARCH_DELAY_MS = 300;
/** Perry's status takes the title's place only after this long, so a moment's reconnect never flashes (T3's delay). */
const HEADER_STATUS_DELAY_MS = 800;
/** Over the kept list, "Updating chats" shows only once Perry's list has been this long coming. */
const UPDATING_AFTER_MS = 1500;
/** What the empty list calls the button that starts a chat. */
const NEW_CHAT_BUTTON = Platform.OS === "android" ? "New chat" : "the pencil";
/** iPhone's bar items and search are native; Android and the web draw round buttons and search in the list. */
const NATIVE_BAR = Platform.OS === "ios";
/** On iOS 26 New chat is beside the tab bar; before it, in the header, and on the web too. */
const NEW_CHAT_IN_HEADER = Platform.OS === "web" || (Platform.OS === "ios" && !NATIVE_LIQUID_GLASS_SUPPORTED);
/** Kept lists from before the list left out a schedule's chats still hold them: they stay out of it. */
const JOB_LABELS = new Set(["Perry job", "Scheduled job"]);

/** The paired Perry this launch has reached: until then a connection is "Connecting…", after it "Reconnecting…". */
let reached: string | null = null;

/** Perry's status for the header, only when something is wrong; the notice below says why. */
function headerStatus(connection: Connection, paused: boolean, wasOnline: boolean): string | null {
  switch (connection.status) {
    case "online": return paused ? "Perry is paused" : null;
    case "connecting": return wasOnline ? "Reconnecting…" : "Connecting…";
    case "restarting": return "Perry is restarting…";
    case "offline": return connection.cause === "phone" ? "You're offline" : "Can't reach Perry";
    case "outdated":
    case "unauthorized": return "Can't reach Perry";
  }
}

/**
 * Without Perry, the one thing the Chats home says below the header (in place of the connection box other screens
 * show): what it is showing, and why Perry is out of reach when that adds something, in plain words.
 */
function unreachable(connection: Connection, kept: boolean): { lead: string; message: string; why: string; retry: boolean } | null {
  if (connection.status !== "offline" && connection.status !== "restarting") return null;
  const phone = connection.status === "offline" && connection.cause === "phone";
  const lead = phone ? "You're offline." : "Can't reach Perry.";
  const list = !kept ? "" : phone ? " These are your chats as last seen; they open when you're back online." : " These are your chats as last seen; they open when Perry is back.";
  // The box's own words when they name something to do (a Wi-Fi sign-in, Tailscale), not an address that didn't answer.
  const why = connection.status === "restarting" ? "Perry is restarting and reconnects on its own."
    : connection.cause === "network" || connection.cause === "tailscale" ? connection.reason
    : connection.cause === "server" ? "Check that Perry is running on your computer." : "";
  return { lead, message: `${lead}${list}${why ? `\n${why}` : ""}`, why, retry: !phone };
}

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

/** The Chats home's one notice without Perry, in T3's notice: what shows, why, and Try again. */
function UnreachableNotice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <View testID="unreachable-notice" accessibilityRole="alert" className="gap-1 rounded-2xl border border-border bg-card px-3.5 py-3">
      <View className="flex-row items-start gap-3">
        <View className="pt-0.5"><SymbolView name="wifi.slash" size={16} tintColorClassName="accent-icon-muted" /></View>
        <AppText textRole="footnote" className="min-w-0 flex-1 font-t3-medium text-foreground">{message}</AppText>
      </View>
      {onRetry ? (
        <Pressable accessibilityRole="button" onPress={onRetry} hitSlop={6} className="min-h-[36px] justify-center self-start pl-7" style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>
          <AppText className="text-sm font-t3-semibold text-primary">Try again</AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

/** What waits on the owner, on top of the list: "Needs you · 2 things are waiting ›". It opens Needs you. */
function NeedsYouBanner({ count, onPress }: { count: number; onPress: () => void }) {
  const waiting = `${count} ${count === 1 ? "thing is" : "things are"} waiting`;
  return (
    <Pressable testID="needs-you-banner" accessibilityRole="button" accessibilityLabel={`Needs you, ${waiting}`} accessibilityHint="Opens Needs you." onPress={onPress}
      className="min-h-[44px] flex-row items-center gap-3 rounded-2xl border border-warning-border bg-warning px-4 py-3" style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
      <SymbolView name="exclamationmark.shield" size={16} tintColorClassName="accent-warning-foreground" type="monochrome" />
      <AppText className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
        <AppText className="text-sm font-t3-semibold text-foreground">Needs you</AppText> · {waiting}
      </AppText>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-warning-foreground" type="monochrome" fallback={<AppText className="text-base text-warning-foreground">›</AppText>} />
    </Pressable>
  );
}

export default function Chats() {
  const { session, connection, retry } = usePerry();
  const { key, serverId } = session!.server;
  const router = useRouter();
  const theme = useUniwindTheme();
  const searchRef = useRef<TextInputInstance>(null);
  const nativeSearchRef = useRef<SearchBarCommands>(null);
  const [typed, setTyped] = useState("");
  // Android and the web: the field shows while the magnifier has it open, or while it holds words.
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  // Settled chats fold into their own screen; a search looks through them too (settle.tsx). Only the owner's own
  // chats, here, in search and on Settled: a schedule's are on the Board.
  const { chats, loadingFirst, loadingMore, error, loadMore, settledKnown } = useChatPages(key, search, search ? undefined : false, true);
  const ownSettled = useLiveMaybe<number>(settledCountName, settledKnown ? { key, personal: true } : null);
  // A Perry from before `personal` counts every settled chat, as it did.
  const ownRefused = Boolean(ownSettled.error?.message.includes("personal"));
  const allSettled = useLiveMaybe<number>(settledCountName, settledKnown && ownRefused ? { key } : null);
  const settledCount = ownRefused ? allSettled : ownSettled;
  const { settle, unsettle, undo, dismiss } = useSettleChat(key);
  // Messages that did not get to Perry, the app closed mid-send among them (E50): their chats say so.
  const client = useConvex();
  const outbox = outboxFor(session!.server, client);
  const outgoing = useOutbox(outbox);
  const unsent = useMemo(() => new Set(outgoing.flatMap((item) => item.stage === "failed" && item.chatId ? [item.chatId as string] : [])), [outgoing]);
  // A new chat's first message that never made the chat has no row to show it in.
  const orphans = outgoing.filter((item) => item.stage === "failed" && !item.chatId);

  // What waits on the owner, read once for the whole list: each chat's approval says what Perry wants, and a chat
  // asking a question says so; together they are the banner's count. Neither takes the list down when it fails or an
  // older Perry lacks it: a chat's own status still says it waits on an approval (status.tsx).
  const approvalsRead = useOptionalQuery(api.approvals.pending, { key }, { missingOk: true });
  const questionsRead = useOptionalQuery(api.questions.pendingForOwner, { key }, { missingOk: true });
  const { waiting, waitingCount } = useMemo(() => {
    // A read that failed keeps what it last gave (react.tsx), which can hold what was answered elsewhere since; for a
    // chat the list has loaded, its live row decides then. An approval stays while its chat says it waits on one (and
    // a chat newly saying so counts), and a question while its chat still works (a question waits inside its reply), so
    // a pending one isn't lost either. What the list hasn't loaded keeps the last read.
    const live = new Map(chats.map((chat) => [chat.id as string, chat.status]));
    const stands = (chatId: string | undefined, status: string) => chatId === undefined || !live.has(chatId) || live.get(chatId) === status;
    const approvals = (approvalsRead.value ?? []).filter((approval) => !approvalsRead.unavailable || stands(approval.chat?.id, "needs-approval"));
    const questions = (questionsRead.value ?? []).filter((question) => !questionsRead.unavailable || stands(question.chatId as string, "running"));
    const byChat = new Map<string, string>();
    for (const approval of approvals) if (approval.chat && !byChat.has(approval.chat.id)) byChat.set(approval.chat.id, `Perry wants to ${APPROVAL_ASKS[approval.kind]}`);
    const unread = approvalsRead.unavailable ? [...live].filter(([id, status]) => status === "needs-approval" && !byChat.has(id)).length : 0;
    const approvalCount = approvals.length + unread;
    return { waiting: { approvals: byChat, questions: new Set(questions.map((question) => question.chatId as string)) } satisfies Waiting, waitingCount: approvalCount + questions.length };
  }, [chats, approvalsRead.value, approvalsRead.unavailable, questionsRead.value, questionsRead.unavailable]);

  // Perry's status in the title's place, as the Board reads the pause (board/pause.tsx), only after a moment.
  const { value: pause } = useOptionalQuery(api.pause.status, { key });
  useEffect(() => { if (connection.status === "online") reached = key; }, [connection.status, key]);
  const wrong = headerStatus(connection, Boolean(pause?.paused), reached === key);
  const wrongShown = useSteady(wrong !== null, HEADER_STATUS_DELAY_MS);
  // The words stay while the status holds after it has cleared.
  const [lastWrong, setLastWrong] = useState(wrong);
  if (wrong !== null && wrong !== lastWrong) setLastWrong(wrong);

  // The list as last seen: painted at once on a cold start while Perry's list comes, and kept for offline (E49).
  const [cached, setCached] = useState<CachedChat[] | null>(null);
  useEffect(() => {
    let current = true;
    void readCachedChats(serverId).then((saved) => { if (current) setCached((shown) => shown ?? saved?.filter((chat) => !chat.label || !JOB_LABELS.has(chat.label)) ?? null); });
    return () => { current = false; };
  }, [serverId]);
  // A first page that failed keeps what was kept: its empty list isn't Perry's.
  const firstPage = useMemo(() => search || loadingFirst || error ? null : chats.slice(0, 30).map((chat): CachedChat => ({
    id: chat.id, title: chat.title, lastMessageAt: chat.lastMessageAt, ...(chatLabel(chat) ? { label: chatLabel(chat) } : {}), ...(chat.unseen ? { unseen: true } : {}),
  })), [chats, search, loadingFirst, error]);
  const firstPageKey = firstPage ? JSON.stringify(firstPage) : null;
  // What is kept is what was last shown, here as on the phone's disk.
  useEffect(() => {
    if (!firstPageKey) return;
    const kept = JSON.parse(firstPageKey) as CachedChat[];
    void writeCachedChats(serverId, kept);
    setCached(kept);
  }, [serverId, firstPageKey]);
  // The kept list stands in for Perry's only until Perry's first page has come since the screen opened; a later
  // reload (a search cleared) keeps what it showed (pages.ts) rather than going back to it.
  const [firstCame, setFirstCame] = useState(false);
  if (!firstCame && !search && chats.length > 0) setFirstCame(true);
  // The top chats, and what the other tabs open with, made ready in memory (warm-up.ts); from the kept list until Perry's comes.
  useWarmUp(key, search ? [] : chats.length ? chats : cached ?? [], connection.status === "online", !loadingFirst || Boolean(cached?.length));

  // Out of reach stays said while Try again (or the next look) connects, so the list's top doesn't change twice.
  const [down, setDown] = useState<Connection | null>(null);
  const isDown = connection.status === "offline" || connection.status === "restarting";
  if (isDown && down !== connection) setDown(connection);
  if (!isDown && connection.status !== "connecting" && down !== null) setDown(null);
  const seen = connection.status === "connecting" && down ? down : connection;
  const offline = seen.status !== "online" && seen.status !== "connecting";
  const showCached = Boolean(!search && cached?.length && chats.length === 0 && (offline || error || (loadingFirst && !firstCame)));
  // Without Perry the list is read only, the kept one and one loaded before alike; while Perry's list comes the kept
  // one opens chats, with a line saying it updates.
  const readOnly = offline && (showCached || chats.length > 0);
  // The kept list is already there: the line says it updates only when Perry is slow to send its own.
  const updating = useSteady(showCached && !offline && loadingFirst, UPDATING_AFTER_MS);
  const loadingShown = useSteady(loadingFirst && !offline);
  const loadingMoreShown = useSteady(loadingMore);
  // A new chat needs Perry: the button waits for the connection, not merely for no failure yet.
  const newChatDisabled = connection.status !== "online";
  const openChat = (chat: { id: string; title: string }) => { rememberTitle(client, chat); router.push(`/chat/${chat.id}`); };

  // How often each chat has left the list, or been brought back by Undo: one that comes back (Undo, Settled, a new
  // message) gets a fresh row even where the list reuses the view it was dismissed in, or never dropped the chat.
  // Keyed on the chat, so it holds one number per chat.
  const [left, setLeft] = useState<Record<string, number>>({});
  const shownIds = useRef<ReadonlySet<string>>(new Set());
  const idsKey = chats.map((chat) => chat.id).join("\n");
  useEffect(() => {
    const ids = new Set(idsKey ? idsKey.split("\n") : []);
    const gone = [...shownIds.current].filter((id) => !ids.has(id));
    shownIds.current = ids;
    if (gone.length) setLeft((all) => ({ ...all, ...Object.fromEntries(gone.map((id) => [id, (all[id] ?? 0) + 1])) }));
  }, [idsKey]);
  // A swipe settles at once, with Undo showing, while the row leaves (T3's withThreadDismissal); the row comes back if
  // Perry refuses.
  const settleRow = (chat: ChatListItem) => {
    const settled = settle(chat);
    void withThreadDismissal(chat.id, () => settled, (ok) => ok);
  };
  const unsettleRow = (chat: ChatListItem) => void withThreadDismissal(chat.id, () => unsettle(chat), (ok) => ok);

  const rows = (showCached ? cached! : chats).map((chat: ChatListItem | CachedChat): HomeListRow => {
    const full = "status" in chat ? chat : null;
    const label = full ? chatLabel(full) : (chat as CachedChat).label;
    const state = chatState(chat, unsent.has(chat.id), waiting);
    const time = when(chat.lastMessageAt);
    const settled = full?.settledAt !== undefined;
    const why = full && !settled ? whyNotSettle(full) : null;
    // Settling needs Perry: out of reach, a row loaded before keeps no swipe.
    const swipeAction: ThreadRowSwipeAction | null = !full || showCached || offline || !settledKnown || why ? null : settled
      ? { label: "Unsettle", icon: "arrow.uturn.backward", accessibilityLabel: `Unsettle ${chat.title}`, swipeHint: "Opens the chat. Swipe left to unsettle.", onPress: () => unsettleRow(full) }
      : { label: "Settle", icon: "checkmark", accessibilityLabel: `Settle ${chat.title}`, swipeHint: "Opens the chat. Swipe left to settle.", onPress: () => settleRow(full) };
    // An approval says what Perry wants on the line under the title, where the chat's kind goes otherwise.
    const line = state?.kind === "approval" && state.line ? state.line : label;
    // The last message goes under the title too, unless a search shows the words it found or an approval says what it wants.
    // Only from Perry: the kept list holds no message words (cache.ts).
    const preview = search || (state?.kind === "approval" && state.line) ? undefined : full?.preview;
    const spoken = (at: number) => [chat.title, stateWords(state, at), label, full?.snippet && search ? full.snippet : preview, time].filter(Boolean).join(", ");
    return {
      key: chat.id,
      threadKey: chat.id,
      testID: "chat-row",
      title: chat.title,
      naming: full?.naming,
      unread: Boolean(chat.unseen),
      status: state ? { kind: state.kind, word: stateLabel(state), ...(state.kind === "working" ? { since: state.since } : {}) } : null,
      timeLabel: time,
      label: line,
      labelIcon: line === label ? chatLabelIcon(label) : undefined,
      preview,
      pinned: full?.pinned,
      snippet: full?.snippet,
      searchQuery: search,
      // The chat's title, where it stands, then what it is: what VoiceOver says, and what the checks read.
      // A working chat's says for how long from the row's own second clock, which only working rows run.
      accessibilityLabel: state?.kind === "working" ? spoken : spoken(Date.now()),
      accessibilityHint: readOnly ? "Opens when Perry is back." : swipeAction ? swipeAction.swipeHint : why ? `Opens the chat. It can't be settled now: ${why}` : "Opens the chat.",
      disabled: readOnly,
      onPress: () => openChat(chat),
      swipeAction,
      resetKey: `${full?.settledAt ?? ""}:${left[chat.id] ?? 0}`,
    };
  });

  // T3's title: Perry's name, or Perry's status in its place while something is wrong.
  // A connection on its way shows T3's spinner; a pause its symbol; out of reach (a restart too), T3's crossed-out
  // Wi-Fi, since without a connection nothing spins.
  const status = wrongShown && lastWrong ? { label: lastWrong, showsProgress: lastWrong === "Connecting…" || lastWrong === "Reconnecting…", icon: lastWrong === "Perry is paused" ? "pause" as const : undefined } : null;
  const brand = <WorkspaceConnectionTitle brand={<CompactBrandTitle allowFontScaling={Platform.OS === "ios"} accessibilityLabel="Perry, Chats" />} status={status} />;
  // The magnifier opens the field (it takes the keyboard as it shows), and closes it and its search again.
  const toggleSearch = () => {
    if (searchOpen || typed) {
      setSearchOpen(false);
      setTyped("");
      setSearch("");
    } else if (!readOnly) setSearchOpen(true);
  };

  const away = unreachable(seen, rows.length > 0);
  const emptyState = deriveHomeEmptyState({ offline, phoneOffline: connection.status === "offline" && connection.cause === "phone", loading: loadingShown, search, settledCount: settledCount.value ?? 0, newChatButton: NEW_CHAT_BUTTON });
  const header = (
    <View>
      {/* Its room is kept, so the list doesn't move when it goes. */}
      <View style={{ height: 2 }}>{updating ? <ProgressLine label="Updating chats" /> : null}</View>
      <View className="gap-3 px-4 pb-2 pt-2">
        {/* Being out of reach is said once, below; a Perry that refuses this phone or needs an update keeps the box. */}
        {connection.status === "outdated" || connection.status === "unauthorized" ? <ConnectionBanner /> : null}
        {offline ? null : <NoEngineNotice serverKey={key} />}
        {waitingCount > 0 && !search ? <NeedsYouBanner count={waitingCount} onPress={() => router.navigate("/board")} /> : null}
        {/* Android and the web: the magnifier's field. A search typed before Perry went out of reach keeps it, so it can still be cleared. */}
        {NATIVE_BAR || !(searchOpen || typed) || (readOnly && !typed) ? null : (
          <View className="flex-row">
            <SearchField inputRef={searchRef} autoFocus accessibilityLabel="Search chats" clearAccessibilityLabel="Clear search" placeholder="Search" value={typed} onChangeText={setTyped} />
          </View>
        )}
        {away && rows.length > 0 ? <UnreachableNotice message={away.message} onRetry={away.retry ? retry : undefined} /> : null}
        {error && !readOnly ? <T3Notice tone="danger" message={error.message} /> : null}
        {orphans.map((item) => (
          <Notice key={item.requestId} message={`A new chat's first message wasn't sent${item.error ? `: ${item.error}` : "."} “${(item.text || item.files.map((file) => file.voice ? "Voice note" : file.name).join(", ")).slice(0, 80)}”`}>
            <View className="flex-row gap-2">
              <Button variant="secondary" label="Remove" onPress={() => outbox.discard(item.requestId)} />
              <Button label="Retry" disabled={offline} onPress={() => outbox.retry(item.requestId)} />
            </View>
          </Notice>
        ))}
      </View>
    </View>
  );
  // Never a spinner without a connection: the kept list, or a plain offline state (deriveHomeEmptyState). The first
  // moment of loading shows nothing, so a quick answer never flashes "Loading chats".
  const empty = (error && !offline) || (loadingFirst && !offline && !loadingShown) ? null : (
    <View className="flex-1 items-center justify-center px-8 py-8">
      <View className="w-full max-w-[430px]">
        {/* Without Perry and nothing kept: why, in the same words as the notice, and Try again. */}
        <EmptyState variant="plain" title={away && offline ? away.lead.replace(/\.$/, "") : emptyState.title}
          detail={away && offline && away.why ? `${emptyState.detail} ${away.why}` : emptyState.detail}
          action={away && offline && away.retry ? <Button variant="secondary" label="Try again" onPress={retry} /> : undefined} />
        {emptyState.loading ? (
          <View className="mt-4 items-center" accessible accessibilityRole="progressbar" accessibilityLabel={emptyState.title}>
            <AppActivityIndicator colorClassName="accent-icon-muted" />
          </View>
        ) : null}
      </View>
    </View>
  );
  // Settled is a shelf at the end with its count, there from the first page on.
  const settledShown = !readOnly && !search && Boolean(settledCount.value);
  const footer = loadingMoreShown || settledShown ? (
    <View>
      {loadingMoreShown ? <View className="items-center py-4"><AppActivityIndicator colorClassName="accent-icon-muted" accessibilityLabel="Loading more chats" /></View> : null}
      {settledShown ? (
        <ThreadListV2SectionLink testID="settled-row" label={`Settled (${settledCount.value})`}
          accessibilityLabel={`Settled, ${settledCount.value} ${settledCount.value === 1 ? "chat" : "chats"}`} onPress={() => router.push("/settled")} />
      ) : null}
    </View>
  ) : null;

  return (
    <AndroidHomeFabLayout label="New chat" disabled={newChatDisabled} onStartNewTask={() => router.push("/chat/new")}>
      <Stack.Screen options={{
        title: "Chats",
        headerTitle: "",
        // Without Liquid Glass the bar is solid, in the list's own colour so no seam shows.
        ...(NATIVE_LIQUID_GLASS_SUPPORTED ? {} : { headerStyle: { backgroundColor: theme["--color-screen"] } }),
        // Android and the web: Perry's name at the leading edge, and round buttons at the trailing one.
        ...(NATIVE_BAR ? {} : {
          // A browser's header puts its leading item at the very edge.
          headerLeft: () => Platform.OS === "web" ? <View className="pl-4">{brand}</View> : brand,
          headerRight: () => (
            <View className="flex-row items-center gap-2">
              {/* Without Perry there is nothing to search, unless a search typed before still shows. */}
              <HeaderRoundButton icon="magnifyingglass" accessibilityLabel={searchOpen || typed ? "Close search" : "Search chats"} disabled={readOnly && !typed} onPress={toggleSearch} />
              <SettingsButton />
              {NEW_CHAT_IN_HEADER ? <HeaderRoundButton icon="square.and.pencil" accessibilityLabel="New chat" disabled={newChatDisabled} onPress={() => router.push("/chat/new")} /> : null}
            </View>
          ),
        }),
      }} />
      {NATIVE_BAR ? (
        <>
          {/* T3's leading title: Perry's name, with no glass behind it, as the bar's title has none. */}
          <Stack.Toolbar placement="left">
            <Stack.Toolbar.View hidesSharedBackground>{brand}</Stack.Toolbar.View>
          </Stack.Toolbar>
          <Stack.Toolbar placement="right">
            {NEW_CHAT_IN_HEADER ? <Stack.Toolbar.Button icon="square.and.pencil" accessibilityLabel="New chat" disabled={newChatDisabled} onPress={() => router.push("/chat/new")} /> : null}
            <Stack.Toolbar.Button icon="gearshape" accessibilityLabel="Settings" onPress={() => router.push("/settings")} />
          </Stack.Toolbar>
          {/* T3's search on iPhone: a round magnifier that opens the field in the bar, kept out of the bottom toolbar;
              before iOS 26, a field under the title, as T3's is. */}
          <Stack.SearchBar ref={nativeSearchRef} placement={NATIVE_LIQUID_GLASS_SUPPORTED ? "integratedButton" : "stacked"} allowToolbarIntegration={false} placeholder="Search" autoCapitalize="none" hideWhenScrolling={false} obscureBackground={false} hideNavigationBar={false}
            onChangeText={(event) => setTyped(event.nativeEvent.text)} onCancelButtonPress={() => setTyped("")} onSearchButtonPress={() => nativeSearchRef.current?.blur()} />
        </>
      ) : null}
      <HomeScreen rows={rows} header={header} footer={footer} empty={empty} onEndReached={() => { if (!showCached) loadMore(); }}>
        <ThreadUndoNotice notice={undo} onUndo={() => {
          if (!undo) return;
          const { id } = undo;
          // A list that never dropped the chat still has its row collapsed: a fresh key brings it back.
          void unsettle(undo, true).then((ok) => { if (ok) setLeft((all) => ({ ...all, [id]: (all[id] ?? 0) + 1 })); });
        }} onDismiss={dismiss} />
      </HomeScreen>
    </AndroidHomeFabLayout>
  );
}
