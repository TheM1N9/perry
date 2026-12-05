import { Stack, useLocalSearchParams, useRouter } from "expo-router";
// The header's height as the native stack measured it (status bar included), which expo-router keeps here.
import { useHeaderHeight } from "expo-router/build/react-navigation/elements/Header/useHeaderHeight";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useConvex, useMutation, useOptionalQuery, usePaginatedQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ChatMessage } from "@/convex/dashboard";
import { Composer } from "~/chats/composer";
import { outboxFor, useOutbox, type Outgoing } from "~/chats/outbox";
import { LiveReply, MessageRow, OutgoingRow, TurnErrorRow, type Server } from "~/chats/rows";
import { SettleControl, SettledLine } from "~/chats/settle";
import { usePerry } from "~/perry/provider";
import { font, radius, size, space, useColors } from "~/theme";
import { ConnectionBanner, Empty, Loading, Text } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

type ChatId = Id<"conversations">;
type Entry =
  | { key: string; message: ChatMessage }
  | { key: string; outgoing: Outgoing }
  | { key: string; live: true }
  | { key: string; failure: { error?: string; errorCode?: string } };

/** The dashboard's page size, so the client keeps the same small first page for a quick return (client/recent-chat.ts). */
const PAGE = 50;
/** Scrolled up this far, a button brings the newest back. */
const JUMP_AFTER = 600;

export default function Thread() {
  const { id: param } = useLocalSearchParams<{ id: string }>();
  const fresh = param === "new";
  const { session, connection } = usePerry();
  const server: Server = { url: session!.server.url, key: session!.server.key };
  const { key } = server;
  const client = useConvex();
  const router = useRouter();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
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

  // An open chat is seen, and each reply that lands while it is open and on screen.
  const isRunning = Boolean(chat?.isRunning);
  useEffect(() => {
    if (!id || !chat || isRunning) return;
    const mark = () => { if (AppState.currentState === "active") void markSeen({ key, id }).catch(() => {}); };
    mark();
    const subscription = AppState.addEventListener("change", mark);
    return () => subscription.remove();
  }, [id, Boolean(chat), isRunning, key, markSeen]);

  const sending = mine.filter((item) => !listed.has(item.requestId));
  const replying = Boolean(chat?.isRunning && !chat.waiting);
  const summaries = useMemo(() => new Map((runs ?? []).flatMap((run) => run.summary ? [[run.runId as string, run.summary]] : [])), [runs]);

  // Oldest first, then turned over for the list, which starts at the newest.
  const entries = useMemo((): Entry[] => {
    const list: Entry[] = [];
    const later: Entry[] = [];
    const lastOfRun = new Map<string, string>();
    for (const message of messages) if (message.runId) lastOfRun.set(message.runId, message.id);
    for (const message of messages) {
      // What waits behind the reply, or joins it, goes after it.
      const behind = replying && message.pending && (message.queued || message.steer?.status === "pending" || message.steer?.status === "preparing");
      (behind ? later : list).push({ key: message.id, message });
      if (message.failure && message.runId && lastOfRun.get(message.runId) === message.id) list.push({ key: `failure:${message.id}`, failure: message.failure });
    }
    if (chat?.lastError && !chat.isRunning && !messages.some((message) => message.failure && message.runId === chat.lastErrorRunId)) {
      list.push({ key: `failure:${chat.lastErrorRunId ?? "last"}`, failure: { error: chat.lastError, errorCode: chat.lastErrorCode } });
    }
    for (const item of sending) (item.duringReply && replying ? later : list).push({ key: `outgoing:${item.requestId}`, outgoing: item });
    if (replying && id) list.push({ key: `live:${id}`, live: true });
    return [...list, ...later].reverse();
  }, [messages, sending, replying, chat, id]);

  const listRef = useRef<FlatList<Entry>>(null);
  const [away, setAway] = useState(false);
  const busy = sending.some((item) => item.stage === "creating" || item.stage === "uploading" || item.stage === "sending");
  const offline = connection.status !== "online";
  const readOnly = Boolean(chat?.contact);

  const send = useCallback((text: string, files: Parameters<typeof outbox.send>[0]["files"]) => {
    if (!fresh && !id) return;
    const requestId = outbox.send({ chatId: id ?? null, text, files, duringReply: replying });
    if (fresh) setMade({ requestId });
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, [fresh, id, outbox, replying]);
  const stop = useCallback(() => { if (id) void stopChat({ key, id }).catch(() => {}); }, [id, key, stopChat]);

  const title = fresh ? "New chat" : chat?.title ?? "";
  if (!fresh && chat === null) {
    return <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{ title: "Chat" }} />
      <Empty title="This chat isn't here" message="It may have been deleted, or not synced to this computer yet." />
    </View>;
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={Platform.OS === "ios" ? headerHeight : 0}>
      <Stack.Screen options={{ title, headerBackTitle: "Chats", ...(id && chat ? { headerRight: () => <SettleControl id={id} title={title} settled={chat.settledAt !== undefined} running={chat.isRunning} offline={offline} /> } : {}) }} />
      <View style={styles.banner}><ConnectionBanner />{id && chat?.settledAt !== undefined ? <SettledLine id={id} title={title} settledAt={chat.settledAt} deletesAt={chat.deletesAt} offline={offline} /> : null}</View>
      <FlatList
        ref={listRef}
        inverted
        data={entries}
        keyExtractor={(entry) => entry.key}
        style={{ flex: 1 }}
        contentContainerStyle={styles.list}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        // Older pages join the far end of the list, so what is on screen stays where it is (E28).
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        onEndReachedThreshold={0.4}
        onEndReached={() => { if (status === "CanLoadMore") loadMore(PAGE); }}
        onScroll={(event) => setAway(event.nativeEvent.contentOffset.y > JUMP_AFTER)}
        scrollEventThrottle={100}
        ListFooterComponent={status === "LoadingMore" ? <Text variant="muted" style={styles.center}>Loading earlier messages…</Text>
          : status === "Exhausted" && messages.length > PAGE ? <Text variant="muted" style={styles.center}>The start of this chat</Text> : undefined}
        ListEmptyComponent={fresh && !made ? <View style={[styles.flip, { padding: space[8] }]}><Empty title="New chat" message="What would you like to get done?" /></View>
          : status === "LoadingFirstPage" && id ? <View style={styles.flip}><Loading label="Loading the conversation" /></View> : undefined}
        renderItem={({ item }) => "message" in item ? <MessageRow message={item.message} server={server} summary={item.message.role === "assistant" && item.message.runId ? summaries.get(item.message.runId) : undefined} />
          : "outgoing" in item ? <OutgoingRow item={item.outgoing} server={server} onRetry={() => outbox.retry(item.outgoing.requestId)} onDiscard={() => outbox.discard(item.outgoing.requestId)} />
          : "live" in item ? <LiveReply server={server} id={id!} />
          : <TurnErrorRow {...item.failure} />}
      />
      {away ? (
        <Pressable accessibilityRole="button" accessibilityLabel={replying ? "Jump to latest, Perry is working" : "Jump to latest"} onPress={() => listRef.current?.scrollToOffset({ offset: 0, animated: true })}
          style={[styles.jump, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={{ ...font("medium"), fontSize: size.sm }}>↓ Jump to latest{replying ? " · Working" : ""}</Text>
        </Pressable>
      ) : undefined}
      <View style={{ paddingBottom: Platform.OS === "ios" ? insets.bottom : 0 }}>
        {readOnly ? (
          <View style={[styles.readOnly, { borderTopColor: colors.border }]} accessibilityRole="text">
            <Text variant="heading">Perry's chat with {chat!.contact!.name}{chat!.contact!.group ? " (a group)" : ""}</Text>
            <Text variant="muted">Read only: what you write here would reach them. Ask in your own chat to tell them something.</Text>
          </View>
        ) : (
          <Composer busy={busy} replying={replying} disabled={offline || (!fresh && !chat) || Boolean(fresh && made)} onSend={send} onStop={stop} />
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 1, width: "100%", maxWidth: 720, alignSelf: "center", paddingVertical: space[3] },
  banner: { paddingHorizontal: space[4] },
  center: { textAlign: "center", padding: space[4] },
  // ListEmptyComponent is drawn upside down in an inverted list.
  flip: { flex: 1, transform: [{ scaleY: -1 }] },
  jump: { position: "absolute", alignSelf: "center", bottom: 110, paddingHorizontal: space[4], paddingVertical: space[2], borderRadius: radius.xl, borderWidth: StyleSheet.hairlineWidth },
  readOnly: { borderTopWidth: StyleSheet.hairlineWidth, padding: space[4], gap: space[1] },
});

