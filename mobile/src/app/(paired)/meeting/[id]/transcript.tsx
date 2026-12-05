/**
 * What was said in a meeting, in order, as the desktop's transcript panel shows it
 * (components/dashboard/screens/meetings.tsx, TranscriptPanel): who spoke (you, or the others on the call), when in
 * the call, and their words. New words show as they come while the call is still being recorded; it is read only
 * while the page is open. The transcript kept with the meeting's notes (src/library/cache.ts) paints first and reads
 * offline.
 */
import { Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { FlatList, View } from "react-native";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { clockOf } from "@/convex/lib/meetings";
import type { MeetingSegment } from "@/convex/meetings";
import { readKeptMeetingPage } from "~/library/cache";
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
  const { key, serverId } = session!.server;
  const colors = useColors();
  const offline = connection.status !== "online";
  const segments = useOptionalQuery(api.meetings.transcript, { key, id });
  const [kept, setKept] = useState<MeetingSegment[] | undefined>(undefined);
  useEffect(() => {
    let current = true;
    void readKeptMeetingPage(serverId, id).then((page) => { if (current) setKept(page?.transcript); });
    return () => { current = false; };
  }, [serverId, id]);
  const said = (segments.value ?? kept)?.filter((segment) => segment.text.trim());
  // The kept transcript, shown because Perry can't answer: said so, as the notes page says it.
  const asSeen = segments.value === undefined && kept !== undefined && (offline || segments.unavailable);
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
        ListHeaderComponent={
          <View className="gap-3">
            <ConnectionBanner />
            {asSeen ? <Text className="text-sm text-foreground-muted">Can't reach Perry. This is the transcript as last seen.</Text> : null}
          </View>
        }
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
