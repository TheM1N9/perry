import { Stack, useRouter } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, TextInput, View } from "react-native";
import { readCachedChats, writeCachedChats, type CachedChat } from "~/chats/cache";
import type { ChatListItem } from "~/chats/contract";
import { chatLabel, when } from "~/chats/labels";
import { useChatPages } from "~/chats/pages";
import { usePerry } from "~/perry/provider";
import { font, radius, size, space, TARGET, useColors } from "~/theme";
import { ConnectionBanner, Empty, Loading, Notice, Text } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

/** Typing pauses this long before the list is searched. */
const SEARCH_DELAY_MS = 300;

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
  const { chats, loadingFirst, loadingMore, done, error, loadMore } = useChatPages(key, search);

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
  const unreachable = offline || Boolean(error);
  // The list as last seen also shows at once on a cold start, while Perry is still being reached: tappable then,
  // read only when Perry can't be reached.
  const showCached = !search && cached && chats.length === 0 && (unreachable || (loadingFirst && connection.status === "connecting"));
  const readOnly = Boolean(showCached) && unreachable;
  // Stable, so a change to one page re-renders only the rows whose chat changed (ChatRow is memoized).
  const open = useCallback((id: string) => router.push(`/chat/${id}`), [router]);
  const renderItem = useCallback(({ item }: { item: ChatListItem | CachedChat }) => <ChatRow chat={item} readOnly={readOnly} onOpen={open} />, [readOnly, open]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{
        headerRight: () => (
          <Pressable accessibilityRole="button" accessibilityLabel="New chat" disabled={readOnly || offline} onPress={() => router.push("/chat/new")}
            hitSlop={8} style={({ pressed }) => ({ minHeight: TARGET, minWidth: TARGET, alignItems: "center", justifyContent: "center", opacity: readOnly || offline ? 0.4 : pressed ? 0.6 : 1 })}>
            <Text style={{ color: colors.primary, ...font("medium") }}>New</Text>
          </Pressable>
        ),
      }} />
      <FlatList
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
            <TextInput value={typed} onChangeText={setTyped} placeholder="Search chats" placeholderTextColor={colors.mutedForeground}
              accessibilityLabel="Search chats" autoCorrect={false} clearButtonMode="while-editing" returnKeyType="search" editable={!readOnly}
              style={[styles.search, font("regular"), { color: colors.foreground, backgroundColor: colors.secondary }]} />
            {readOnly ? <Notice tone="quiet" message="Perry isn't reachable. These are your chats as last seen; they open when Perry is back." /> : undefined}
            {error && !showCached ? <Notice message={error.message} /> : undefined}
          </View>
        }
        ListEmptyComponent={loadingFirst && !showCached ? <Loading label={search ? "Searching" : "Loading chats"} />
          : error ? undefined
          : search ? <Empty title="Nothing found" message={`No chat has “${search}” in its title or messages.`} />
          : <Empty title="No chats yet" message="Start one with New. Your chats with Perry on any device show up here." />}
        ListFooterComponent={loadingMore ? <ActivityIndicator style={{ padding: space[4] }} color={colors.primary} accessibilityLabel="Loading more chats" />
          : chats.length > 0 && done && !showCached ? <View style={{ height: space[8] }} /> : undefined}
        renderItem={renderItem}
      />
    </View>
  );
}

const ChatRow = memo(function ChatRow({ chat, onOpen, readOnly }: { chat: ChatListItem | CachedChat; onOpen: (id: string) => void; readOnly: boolean }) {
  const colors = useColors();
  const full = "status" in chat ? chat : null;
  const label = full ? chatLabel(full) : (chat as CachedChat).label;
  const status = full?.status === "running" ? "Working…" : full?.status === "needs-approval" ? "Needs your approval" : full?.status === "error" ? "Couldn't finish" : null;
  const description = [chat.title, label, status, chat.unseen ? "new reply" : null, when(chat.lastMessageAt)].filter(Boolean).join(", ");
  return (
    <Pressable testID="chat-row" accessibilityRole="button" accessibilityLabel={description} accessibilityState={{ disabled: readOnly }} disabled={readOnly} onPress={() => onOpen(chat.id)}
      style={({ pressed }) => [styles.row, { borderBottomColor: colors.border, opacity: pressed ? 0.6 : 1 }]}>
      <View style={styles.rowTop}>
        {chat.unseen ? <View style={[styles.dot, { backgroundColor: colors.primary }]} /> : undefined}
        {full?.pinned ? <Text variant="muted" importantForAccessibility="no">📌</Text> : undefined}
        <Text numberOfLines={1} style={[{ flex: 1 }, chat.unseen ? font("semibold") : null]}>{chat.title}</Text>
        <Text variant="muted">{when(chat.lastMessageAt)}</Text>
      </View>
      {label || status ? (
        <View style={styles.rowTop}>
          {label ? <Text variant="muted" style={[styles.chip, { backgroundColor: colors.secondary }]}>{label}</Text> : undefined}
          {status ? <Text variant="muted" style={{ color: full?.status === "error" ? colors.destructive : full?.status === "needs-approval" ? colors.warning : colors.primary }}>{status}</Text> : undefined}
        </View>
      ) : undefined}
      {full?.snippet ? <Text variant="muted" numberOfLines={2}>{full.snippet}</Text> : undefined}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  list: { flexGrow: 1, width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: space[4], paddingTop: space[2] },
  search: { minHeight: TARGET, borderRadius: radius.lg, paddingHorizontal: space[3], fontSize: size.base },
  row: { minHeight: TARGET + 12, justifyContent: "center", gap: space[1], paddingVertical: space[3], borderBottomWidth: StyleSheet.hairlineWidth },
  rowTop: { flexDirection: "row", alignItems: "center", gap: space[2] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  chip: { paddingHorizontal: space[2], paddingVertical: 1, borderRadius: radius.sm, overflow: "hidden", fontSize: size.xs },
});
