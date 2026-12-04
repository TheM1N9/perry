import { Stack, useRouter } from "expo-router";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from "react-native";
import { deletesIn } from "@/lib/settled";
import type { ChatListItem } from "~/chats/contract";
import { when } from "~/chats/labels";
import { useChatPages } from "~/chats/pages";
import { Swipeable, UndoBar, useSettleChat } from "~/chats/settle";
import { usePerry } from "~/perry/provider";
import { space, TARGET, useColors } from "~/theme";
import { ConnectionBanner, Empty, Loading, Notice, Text } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

/**
 * Settled chats, newest settled first as Perry pages them, each a swipe from coming back (convex/settle.ts). A
 * settled chat Perry deletes after the owner's days says when.
 */
export default function Settled() {
  const { session } = usePerry();
  const { key } = session!.server;
  const router = useRouter();
  const colors = useColors();
  const { chats, loadingFirst, loadingMore, error, loadMore } = useChatPages(key, "", true);
  const { unsettle, undo, dismiss } = useSettleChat(key);
  const sorted = [...chats].sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0));
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{ title: "Settled", headerBackTitle: "Chats" }} />
      <FlatList<ChatListItem>
        data={sorted}
        keyExtractor={(chat) => chat.id}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.list}
        onEndReachedThreshold={0.5}
        onEndReached={loadMore}
        ListHeaderComponent={<View style={{ gap: space[3], paddingBottom: space[2] }}>
          <ConnectionBanner />
          {error ? <Notice message={error.message} /> : undefined}
          {sorted.length ? <Text variant="muted">Swipe a chat left to bring it back. A new message in it does too.</Text> : undefined}
        </View>}
        ListEmptyComponent={loadingFirst ? <Loading label="Loading settled chats" /> : error ? undefined
          : <Empty title="Nothing settled" message="Swipe a chat left in Chats to settle it when you're done with it. Settled chats wait here." />}
        ListFooterComponent={loadingMore ? <ActivityIndicator style={{ padding: space[4] }} color={colors.primary} accessibilityLabel="Loading more chats" /> : <View style={{ height: space[8] }} />}
        renderItem={({ item }) => {
          const gone = item.deletesAt !== undefined ? deletesIn(item.deletesAt) : undefined;
          return (
            <Swipeable label="Unsettle" onSwipe={() => void unsettle(item)}>
              <Pressable testID="settled-chat" accessibilityRole="button" accessibilityLabel={[item.title, "settled", gone, when(item.lastMessageAt)].filter(Boolean).join(", ")}
                onPress={() => router.push(`/chat/${item.id}`)} style={({ pressed }) => [styles.row, { borderBottomColor: colors.border, opacity: pressed ? 0.6 : 1 }]}>
                <View style={styles.rowTop}>
                  <Text numberOfLines={1} style={{ flex: 1 }}>{item.title}</Text>
                  <Text variant="muted">{when(item.lastMessageAt)}</Text>
                </View>
                {gone ? <Text variant="muted" testID="deletes-in">{gone}</Text> : undefined}
              </Pressable>
            </Swipeable>
          );
        }}
      />
      <UndoBar undo={undo} onUndo={dismiss} onDismiss={dismiss} />
    </View>
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 1, width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: space[4], paddingTop: space[2] },
  row: { minHeight: TARGET + 12, justifyContent: "center", gap: space[1], paddingVertical: space[3], borderBottomWidth: StyleSheet.hairlineWidth },
  rowTop: { flexDirection: "row", alignItems: "center", gap: space[2] },
});
