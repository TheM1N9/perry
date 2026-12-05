import { Stack, useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, TextInput, View } from "react-native";
import { useConvex, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { isRunnable } from "@/convex/lib/engines";
import { readCachedChats, writeCachedChats, type CachedChat } from "~/chats/cache";
import type { ChatListItem } from "~/chats/contract";
import { chatLabel, when } from "~/chats/labels";
import { outboxFor, useOutbox } from "~/chats/outbox";
import { useChatPages } from "~/chats/pages";
import { settledCountName, Swipeable, UndoBar, useLiveMaybe, useSettleChat } from "~/chats/settle";
import { ChatStateLabel, chatState, stateWords, useClock } from "~/chats/status";
import { whyNotSettle } from "@/lib/settled";
import { usePerry } from "~/perry/provider";
import { font, radius, size, space, TARGET, useColors } from "~/theme";
import { Button, ConnectionBanner, Empty, Loading, Notice, Text } from "~/ui";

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
  return <Notice message="Perry can't answer yet: no engine is installed and signed in on your computer. Open Perry on that computer and choose Settings → Engines to install and sign in to one." />;
}

export default function Chats() {
  const { session, connection } = usePerry();
  const { key, serverId } = session!.server;
  const router = useRouter();
  const colors = useColors();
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
  const showCached = !search && cached && chats.length === 0 && (offline || Boolean(error));

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{
        headerRight: () => (
          <Pressable accessibilityRole="button" accessibilityLabel="New chat" disabled={showCached || offline} onPress={() => router.push("/chat/new")}
            hitSlop={8} style={({ pressed }) => ({ minHeight: TARGET, minWidth: TARGET, alignItems: "center", justifyContent: "center", opacity: showCached || offline ? 0.4 : pressed ? 0.6 : 1 })}>
            <Text style={{ color: colors.primary, ...font("medium") }}>New</Text>
          </Pressable>
        ),
      }} />
      <FlatList<ChatListItem | CachedChat>
        data={showCached ? cached : chats}
        keyExtractor={(chat) => chat.id}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={styles.list}
        onEndReachedThreshold={0.5}
        onEndReached={() => { if (!showCached) loadMore(); }}
        ListHeaderComponent={
          <View style={{ gap: space[3], paddingBottom: space[2] }}>
            <ConnectionBanner />
            {offline ? undefined : <NoEngineNotice serverKey={key} />}
            <TextInput value={typed} onChangeText={setTyped} placeholder="Search chats" placeholderTextColor={colors.mutedForeground}
              accessibilityLabel="Search chats" autoCorrect={false} clearButtonMode="while-editing" returnKeyType="search" editable={!showCached}
              style={[styles.search, font("regular"), { color: colors.foreground, backgroundColor: colors.secondary }]} />
            {showCached ? <Notice tone="quiet" message="Perry isn't reachable. These are your chats as last seen; they open when Perry is back." /> : undefined}
            {error && !showCached ? <Notice message={error.message} /> : undefined}
            {orphans.map((item) => (
              <Notice key={item.requestId} message={`A new chat's first message wasn't sent${item.error ? `: ${item.error}` : "."} “${(item.text || item.files.map((file) => file.voice ? "Voice note" : file.name).join(", ")).slice(0, 80)}”`}>
                <View style={styles.actions}>
                  <Button variant="secondary" label="Remove" onPress={() => outbox.discard(item.requestId)} />
                  <Button label="Retry" disabled={offline} onPress={() => outbox.retry(item.requestId)} />
                </View>
              </Notice>
            ))}
          </View>
        }
        ListEmptyComponent={loadingFirst && !showCached ? <Loading label={search ? "Searching" : "Loading chats"} />
          : error ? undefined
          : search ? <Empty title="Nothing found" message={`No chat has “${search}” in its title or messages.`} />
          : settledCount.value ? <Empty title="All settled" message="Start a new chat with New, or bring one back from Settled below." />
          : <Empty title="No chats yet" message="Start one with New. Your chats with Perry on any device show up here." />}
        ListFooterComponent={loadingMore ? <ActivityIndicator style={{ padding: space[4] }} color={colors.primary} accessibilityLabel="Loading more chats" />
          : done && !showCached && !search && settledCount.value ? (
            <Pressable testID="settled-row" accessibilityRole="button" accessibilityLabel={`Settled, ${settledCount.value} ${settledCount.value === 1 ? "chat" : "chats"}`} onPress={() => router.push("/settled")}
              style={({ pressed }) => [styles.row, styles.rowTop, { borderBottomColor: colors.border, opacity: pressed ? 0.6 : 1, marginBottom: space[8] }]}>
              <Text variant="muted" style={{ flex: 1 }}>Settled</Text>
              <Text variant="muted" style={{ fontVariant: ["tabular-nums"] }}>{settledCount.value}</Text>
              <Text variant="muted" importantForAccessibility="no">›</Text>
            </Pressable>
          )
          : chats.length > 0 && done && !showCached ? <View style={{ height: space[8] }} /> : undefined}
        renderItem={({ item }) => {
          const row = <ChatRow chat={item} now={now} unsent={unsent.has(item.id)} readOnly={Boolean(showCached)} onPress={() => router.push(`/chat/${item.id}`)} />;
          if (showCached || !settledKnown || !("status" in item)) return row;
          const settled = item.settledAt !== undefined;
          return <Swipeable label={settled ? "Unsettle" : "Settle"} disabled={!settled && Boolean(whyNotSettle(item))} onSwipe={() => void (settled ? unsettle(item) : settle(item))}>{row}</Swipeable>;
        }}
      />
      <UndoBar undo={undo} onUndo={() => undo && void unsettle(undo, true)} onDismiss={dismiss} />
    </View>
  );
}

function ChatRow({ chat, onPress, readOnly, unsent, now }: { chat: ChatListItem | CachedChat; onPress: () => void; readOnly: boolean; unsent: boolean; now: number }) {
  const colors = useColors();
  const full = "status" in chat ? chat : null;
  const label = full ? chatLabel(full) : (chat as CachedChat).label;
  const state = chatState(chat, unsent);
  const description = [chat.title, label, stateWords(state, now), when(chat.lastMessageAt)].filter(Boolean).join(", ");
  return (
    <Pressable testID="chat-row" accessibilityRole="button" accessibilityLabel={description} accessibilityState={{ disabled: readOnly }} disabled={readOnly} onPress={onPress}
      style={({ pressed }) => [styles.row, { borderBottomColor: colors.border, opacity: pressed ? 0.6 : 1 }]}>
      <View style={styles.rowTop}>
        {full?.pinned ? <Text variant="muted" importantForAccessibility="no">📌</Text> : undefined}
        <Text numberOfLines={1} style={[{ flex: 1 }, chat.unseen ? font("semibold") : null]}>{chat.title}</Text>
        <Text variant="muted">{when(chat.lastMessageAt)}</Text>
      </View>
      {label || state ? (
        <View style={styles.rowTop}>
          {state ? <ChatStateLabel state={state} now={now} /> : undefined}
          {label ? <Text variant="muted" style={[styles.chip, { backgroundColor: colors.secondary }]}>{label}</Text> : undefined}
        </View>
      ) : undefined}
      {full?.snippet ? <Text variant="muted" numberOfLines={2}>{full.snippet}</Text> : undefined}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 1, width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: space[4], paddingTop: space[2] },
  search: { minHeight: TARGET, borderRadius: radius.lg, paddingHorizontal: space[3], fontSize: size.base },
  row: { minHeight: TARGET + 12, justifyContent: "center", gap: space[1], paddingVertical: space[3], borderBottomWidth: StyleSheet.hairlineWidth },
  rowTop: { flexDirection: "row", alignItems: "center", gap: space[2] },
  actions: { flexDirection: "row", gap: space[2] },
  chip: { paddingHorizontal: space[2], paddingVertical: 1, borderRadius: radius.sm, overflow: "hidden", fontSize: size.xs },
});
