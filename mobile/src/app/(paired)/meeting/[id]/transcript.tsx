/**
 * What was said in a meeting, in order, as the desktop's transcript panel shows it
 * (components/dashboard/screens/meetings.tsx, TranscriptPanel): who spoke (you, or the others on the call), when in
 * the call, and their words. New words show as they come while the call is still being recorded; it is read only
 * while the page is open.
 */
import { Stack, useLocalSearchParams } from "expo-router";
import { FlatList, View } from "react-native";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { clockOf } from "@/convex/lib/meetings";
import { usePerry } from "~/perry/provider";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { EmptyState } from "~/t3/components/ui/EmptyState";
import { useColors } from "~/theme";
import { ConnectionBanner, Loading } from "~/ui";
import { useSteady } from "~/ui/steady";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function Transcript() {
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const { session, connection } = usePerry();
  const key = session!.server.key;
  const colors = useColors();
  const offline = connection.status !== "online";
  const segments = useOptionalQuery(api.meetings.transcript, { key, id });
  const said = segments.value?.filter((segment) => segment.text.trim());
  const loading = useSteady(said === undefined && !offline && !segments.unavailable);
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{ title: "Transcript" }} />
      <FlatList
        testID="meeting-transcript-page"
        data={said ?? []}
        keyExtractor={(segment) => String(segment.seq)}
        contentInsetAdjustmentBehavior="automatic"
        initialNumToRender={30}
        contentContainerStyle={{ width: "100%", maxWidth: 640, alignSelf: "center", paddingHorizontal: 16, paddingTop: 12, paddingBottom: 40, gap: 18 }}
        ListHeaderComponent={<ConnectionBanner />}
        renderItem={({ item: segment }) => (
          <View className="gap-1">
            <View className="flex-row items-baseline gap-2">
              <Text className="font-t3-medium text-sm text-foreground">{segment.source === "you" ? "You" : "Others"}</Text>
              <Text className="text-xs tabular-nums text-foreground-muted">{clockOf(segment.startMs)}</Text>
            </View>
            <Text selectable className="text-base leading-6 text-foreground">{segment.text}</Text>
          </View>
        )}
        ListEmptyComponent={
          said ? <EmptyState variant="plain" title="No speech transcribed" detail="Nothing was written down from this call." />
            : offline || segments.unavailable ? <EmptyState variant="plain" title="Can't show the transcript" detail="Can't reach Perry. The transcript shows here once Perry is back." />
              : loading ? <Loading label="Opening the transcript" /> : undefined
        }
      />
    </View>
  );
}
