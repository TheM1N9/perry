/**
 * What was said in a meeting, in order, as the desktop's transcript panel shows it
 * (components/dashboard/screens/meetings.tsx, TranscriptPanel): who spoke (you, or the others on the call), when in
 * the call, and their words. New words show as they come while the call is still being recorded; it is read only
 * while the page is open. The transcript kept with the meeting's notes (src/library/cache.ts) paints first and reads
 * offline.
 */
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, View } from "react-native";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { clockOf } from "@/convex/lib/meetings";
import type { MeetingSegment } from "@/convex/meetings";
import { readKeptMeetingPage } from "~/library/cache";
import { usePerry } from "~/perry/provider";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { EmptyState } from "~/t3/components/ui/EmptyState";
import { ConnectionBanner } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function Transcript() {
  const { id = "", at } = useLocalSearchParams<{ id: string; at?: string }>();
  const { session, connection } = usePerry();
  const { key, serverId } = session!.server;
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
  // An action item's time: the line said then is marked and scrolled to, once, wherever it is in the call.
  const target = at !== undefined && Number.isFinite(Number(at)) ? Number(at) : undefined;
  const mark = target === undefined || !said?.length ? -1 : said.reduce((found, segment, index) => (segment.startMs <= target ? index : found), 0);
  const list = useRef<FlatList<MeetingSegment>>(null);
  const scrolled = useRef(false);
  // A far line is not measured until the list has gone near it: it goes to where it roughly is, then is asked again.
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tries = useRef(0);
  useEffect(() => () => clearTimeout(retry.current), []);
  useEffect(() => {
    if (mark < 0 || scrolled.current) return;
    scrolled.current = true;
    list.current?.scrollToIndex({ index: mark, viewPosition: 0.3, animated: false });
  }, [mark]);
  // Each voice told apart, once, for the "Who spoke" row; naming one is for Perry to take, so nothing is shown offline or of a kept copy.
  const voices = useMemo(() => {
    if (segments.value === undefined) return [];
    const seen = new Map<string, string>();
    for (const segment of segments.value) if (segment.speaker && segment.text.trim()) seen.set(segment.speaker, segment.name ?? segment.speaker);
    return [...seen].sort((a, b) => Number(a[0].slice(1)) - Number(b[0].slice(1)));
  }, [segments.value]);
  const asSeen = segments.value === undefined && kept !== undefined && (offline || segments.unavailable);
  return (
    <View className="flex-1 bg-screen">
      <Stack.Screen options={{ title: "Transcript" }} />
      <FlatList
        ref={list}
        onScrollToIndexFailed={(info) => {
          if (tries.current++ >= 6) return;
          list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
          clearTimeout(retry.current);
          retry.current = setTimeout(() => list.current?.scrollToIndex({ index: info.index, viewPosition: 0.3, animated: false }), 120);
        }}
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
            {voices.length && !offline ? (
              <View accessibilityLabel="Who spoke" className="gap-2">
                <Text accessibilityRole="header" textRole="footnote" className="px-1 font-t3-medium text-foreground-muted">Who spoke</Text>
                <View className="flex-row flex-wrap gap-2">
                  {voices.map(([speaker, label]) => (
                    <Pressable key={speaker} testID="meeting-speaker-chip" accessibilityRole="button" accessibilityLabel={`${label}. Rename`}
                      onPress={() => router.push({ pathname: "/meeting/[id]/speaker", params: { id, speaker } })}
                      className="min-h-[36px] max-w-full justify-center rounded-full border border-control-border bg-control px-3 active:opacity-70">
                      <Text numberOfLines={1} className="text-sm text-foreground">{label}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        }
        renderItem={({ item: segment, index }) => (
          <View className={`gap-1 ${index === mark ? "-mx-2 rounded-lg bg-subtle-strong px-2 py-1" : ""}`}>
            <View className="flex-row items-baseline gap-2">
              <Text className="font-t3-semibold text-sm text-foreground">{segment.name ?? (segment.source === "you" ? "You" : "Others")}</Text>
              <Text className="text-xs tabular-nums text-foreground-tertiary">{clockOf(segment.startMs)}</Text>
            </View>
            <Text selectable className="text-base leading-6 text-foreground">{segment.text}</Text>
          </View>
        )}
        ListEmptyComponent={
          said ? <EmptyState variant="plain" title="No speech transcribed" detail="Nothing was written down from this call." />
            : offline || segments.unavailable ? <EmptyState variant="plain" title="Can't show the transcript" detail="Can't reach Perry. The transcript shows here once Perry is back." />
              : undefined
        }
      />
    </View>
  );
}
