import { Stack, useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { View } from "react-native";
import type { Id } from "@/convex/_generated/dataModel";
import { deletesIn } from "@/lib/settled";
import type { ChatListItem } from "~/chats/contract";
import { chatLabel, chatLine, when } from "~/chats/labels";
import { useChatPages } from "~/chats/pages";
import { useProjects } from "~/chats/projects";
import { useSettleChat } from "~/chats/settle";
import { prepareChat } from "~/chats/warm";
import { usePerry } from "~/perry/provider";
import { AppActivityIndicator } from "~/t3/components/ui/AppActivityIndicator";
import { AppText } from "~/t3/components/ui/AppText";
import { EmptyState } from "~/t3/components/ui/EmptyState";
import { Notice as T3Notice } from "~/t3/components/ui/Notice";
import { HomeScreen, type HomeListRow } from "~/t3/features/home/HomeScreen";
import { withThreadDismissal } from "~/t3/features/home/thread-dismissal";
import { ThreadUndoNotice } from "~/t3/features/home/ThreadUndoNotice";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { GLASS_HEADER_OPTIONS } from "~/t3/native/glass-header-options";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "~/t3/native/native-glass";
import { ConnectionBanner } from "~/ui";
import { useSteady } from "~/ui/steady";

export { ScreenError as ErrorBoundary } from "~/ui";

/**
 * Settled chats, newest settled first as Perry pages them, each a swipe from coming back (convex/settle.ts), in the
 * Chats tab's rows (T3 Code's, src/t3), under the tab's glass header. A settled chat Perry deletes after the owner's
 * days says when. Only the owner's own chats, as on Chats: a schedule's are on the Board. `project`: only that one's, from its chats.
 */
export default function Settled() {
  const focused = useIsFocused();
  const { project } = useLocalSearchParams<{ project?: Id<"projects"> }>();
  const { session, connection } = usePerry();
  const { key } = session!.server;
  const router = useRouter();
  const theme = useUniwindTheme();
  const { chats, loadingFirst, loadingMore, error, loadMore } = useChatPages(key, "", true, true, project);
  const projects = useProjects(session!.server);
  const { unsettle, undo, dismiss } = useSettleChat(key);
  const offline = connection.status !== "online" && connection.status !== "connecting";
  // Spinners wait a moment and then stay a moment, so a quick answer never flashes one.
  const loadingShown = useSteady(loadingFirst && !offline);
  const loadingMoreShown = useSteady(loadingMore);
  const sorted = [...chats].sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0));
  const unsettleRow = (chat: ChatListItem) => void withThreadDismissal(chat.id, () => unsettle(chat), (ok) => ok);
  const rows = sorted.map((chat): HomeListRow => {
    const gone = chat.deletesAt !== undefined ? deletesIn(chat.deletesAt) : undefined;
    const kind = gone ? { label: gone, labelIcon: "trash" as const } : chatLine(chatLabel(chat), chat.projectId, projects);
    const time = when(chat.lastMessageAt);
    const swipeAction = offline ? null : { label: "Unsettle", icon: "arrow.uturn.backward" as const, accessibilityLabel: `Unsettle ${chat.title}`, swipeHint: "Opens the chat. Swipe left to unsettle.", onPress: () => unsettleRow(chat) };
    return {
      key: chat.id,
      threadKey: chat.id,
      testID: "settled-chat",
      title: chat.title,
      naming: chat.naming,
      unread: false,
      status: null,
      timeLabel: time,
      // When Perry deletes it takes the line under the title; what kind of chat it is otherwise.
      ...kind,
      engine: chat.engine,
      preview: chat.preview,
      accessibilityLabel: [chat.title, "settled", kind.label, chat.preview, time].filter(Boolean).join(", "),
      accessibilityHint: swipeAction ? swipeAction.swipeHint : "Opens the chat. It can be unsettled when Perry is back.",
      onPress: () => { prepareChat(session!.client, key, chat); router.push(`/chat/${chat.id}`); },
      resetKey: String(chat.settledAt ?? ""),
      swipeAction,
    };
  });
  const header = (
    <View className="gap-3 px-4 pb-2 pt-2">
      <ConnectionBanner />
      {error ? <T3Notice tone="danger" announce={focused} message={error.message} /> : null}
      {sorted.length ? <AppText textRole="footnote" className="px-1 text-foreground-muted">A new message, or a swipe left, brings a chat back.</AppText> : null}
    </View>
  );
  // Never a spinner without a connection.
  const empty = error || (loadingFirst && !offline && !loadingShown) ? null : (
    <View className="flex-1 items-center justify-center px-8 py-8">
      <View className="w-full max-w-[430px]">
        {offline ? <EmptyState variant="plain" title="Can't reach Perry" detail="Your settled chats show here once Perry is back." />
          : loadingShown ? (
            <>
              <EmptyState variant="plain" title="Loading settled chats" detail="Getting them from Perry." />
              <View className="mt-4 items-center" accessible accessibilityRole="progressbar" accessibilityLabel="Loading settled chats"><AppActivityIndicator colorClassName="accent-icon-muted" /></View>
            </>
          ) : <EmptyState variant="plain" title="Nothing settled" detail="Swipe a chat left in Chats to settle it. Settled chats wait here." />}
      </View>
    </View>
  );
  return (
    <>
      <Stack.Screen options={{ ...GLASS_HEADER_OPTIONS, title: "Settled", ...(NATIVE_LIQUID_GLASS_SUPPORTED ? {} : { headerStyle: { backgroundColor: theme["--color-screen"] } }) }} />
      <HomeScreen rows={rows} header={header} empty={empty} onEndReached={loadMore}
        footer={loadingMoreShown ? <View className="items-center py-4"><AppActivityIndicator colorClassName="accent-icon-muted" accessibilityLabel="Loading more chats" /></View> : null}>
        <ThreadUndoNotice notice={undo} onDismiss={dismiss} />
      </HomeScreen>
    </>
  );
}
