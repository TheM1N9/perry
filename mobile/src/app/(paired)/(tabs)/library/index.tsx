/**
 * The Library tab: Perry's Library and Meetings (components/dashboard/screens/library.tsx, meetings.tsx), switched by
 * a segmented control. Files: a grid of every file the owner gave Perry and every file Perry made, filtered by who
 * made it, found by name and grouped by how recent it is; a tap opens its page (file/[id].tsx). Meetings: the calls
 * the desktop pet took notes of, by day, newest first, found by title, and, once typing pauses and Perry is reachable, by
 * what its notes and transcript say (library/search.tsx), a moment said opening the transcript there; a tap opens its notes (meeting/[id]/index.tsx). Recording,
 * templates and meeting settings stay with the desktop pet.
 *
 * Each view paints at once from the copy kept on the phone, with a thin line while it updates, and offline shows that
 * copy, read only. Only the view on screen is read, and only while the tab is in focus. `?view=meetings` opens on
 * Meetings.
 */
import { router, Stack, useIsFocused, useLocalSearchParams } from "expo-router";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SectionList, View, type TextInputInstance } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { functionName } from "@/client/backend";
import { useAction, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { LibraryItem } from "@/convex/library";
import type { MeetingHit, MeetingSummary } from "@/convex/meetings";
import { readKeptFiles, readKeptMeetings, writeKeptFiles, writeKeptMeetings } from "~/library/cache";
import type { Server } from "~/library/files";
import { byRecency, filesShown, meetingDays, WHO, type Who } from "~/library/list";
import { LibraryNotice } from "~/library/notice";
import { FileTile, GroupHeader, MeetingRow } from "~/library/rows";
import { kindOf, libraryItem, openMedia } from "~/media/media";
import { HitRow, SEARCH_DELAY_MS, SEARCH_MIN, useMeetingSearch } from "~/library/search";
import { useKept } from "~/library/use-kept";
import { serverNow } from "~/perry/clock";
import { usePrefetch } from "~/perry/prefetch";
import { usePerry } from "~/perry/provider";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { Button } from "~/t3/components/ui/Button";
import { Chip } from "~/t3/components/ui/Chip";
import { EmptyState } from "~/t3/components/ui/EmptyState";
import { SearchField } from "~/t3/components/ui/SearchField";
import { SegmentedControl } from "~/t3/components/ui/SegmentedControl";
import { MOBILE_SHAPE } from "~/t3/lib/designTokens";
import { useKeepTop } from "~/ui/keep-top";
import { ConnectionBanner } from "~/ui";
import { VersionSkewNotice } from "~/updates/skew-notice";
import { BehindBar, tabTitle, UnderBar, useAwayTitle } from "~/ui/header";
import { ProgressLine } from "~/ui/progress-line";
import { useSteady } from "~/ui/steady";

export { ScreenError as ErrorBoundary } from "~/ui";

type Pane = "files" | "meetings";
const PANES: ReadonlyArray<{ value: Pane; label: string }> = [{ value: "files", label: "Files" }, { value: "meetings", label: "Meetings" }];
/** The grid's widest, and the room between tiles. */
const MAX_WIDTH = 640;
const GAP = 12;
/** Dates turn from a time to a day as the day goes: Perry's clock, this often, while the tab is in focus. */
const CLOCK_MS = 60_000;

/** Meetings whose notes are asked ahead. */
const AHEAD = 3;
const MEETING = functionName(api.meetings.get);

export default function Library() {
  const { session, connection } = usePerry();
  const { key, url, serverId } = session!.server;
  const server = useMemo<Server>(() => ({ url, key }), [url, key]);
  const focused = useIsFocused();
  const params = useLocalSearchParams<{ view?: string }>();
  const [view, setView] = useState<Pane>(params.view === "meetings" ? "meetings" : "files");
  useEffect(() => { if (params.view === "files" || params.view === "meetings") setView(params.view); }, [params.view]);
  const offline = connection.status !== "online";
  const now = useClock(focused);

  const files = useOptionalQuery(api.library.list, focused && view === "files" ? { key } : "skip");
  const meetings = useOptionalQuery(api.meetings.list, focused && view === "meetings" ? { key } : "skip");
  const shownFiles = useKept(files.value?.items, serverId, readKeptFiles, writeKeptFiles);
  const shownMeetings = useKept(meetings.value, serverId, readKeptMeetings, writeKeptMeetings);
  // The newest meetings' notes asked ahead while their list shows, so the one opened shows them at once.
  const ahead = useMemo(() => view === "meetings" && meetings.value ? meetings.value.slice(0, AHEAD).map((meeting) => ({ name: MEETING, args: { key, id: meeting.id } })) : [], [view, meetings.value, key]);
  usePrefetch(ahead, focused && !offline);
  // Opened: what Perry wrote into his folder since, and what is gone from it, is caught up with (as the desktop does).
  // The change stream reports any files the scan added or removed.
  const refresh = useAction(api.library.refresh, { refresh: false });
  useEffect(() => {
    if (focused && view === "files" && !offline) void refresh({ key }).catch(() => {});
  }, [focused, view, offline, key, refresh]);

  const live = view === "files" ? files.value !== undefined : meetings.value !== undefined;
  const unavailable = view === "files" ? files.unavailable : meetings.unavailable;
  const shown = view === "files" ? shownFiles : shownMeetings;
  const updating = focused && !live && !offline && !unavailable;
  const away = useAwayTitle();
  const lining = useSteady(updating && shown !== null);
  const checking = useSteady(updating && shown === null);

  return (
    <View className="flex-1 bg-screen">
      <Stack.Screen options={tabTitle("Library", away)} />
      {/* The switch heads the list, so it scrolls under T3's clear bar with the rest. The list's own sides (16), not
          px-4, which is 14 at Perry's rem: the switch lines up with the search and grid. */}
      {(() => {
        const top = (
          <View className="w-full gap-3 self-center pt-2" style={{ maxWidth: MAX_WIDTH }}>
            <ConnectionBanner />
            <VersionSkewNotice />
            <SegmentedControl options={PANES} selected={view} onSelect={(next) => { setView(next); router.setParams({ view: next }); }} role="tab" />
            {view === "meetings" && !offline && connection.version.phoneRecording
              ? <Button label="Record a meeting" tone="primary" fullWidth onPress={() => router.push("/meeting/record")} />
              : null}
            {offline && shown ? <Text className="px-2 text-sm text-foreground-muted">{view === "files" ? "These are your files" : "These are your meetings"} as last seen. Nothing can be changed until Perry is back.</Text> : null}
          </View>
        );
        return view === "files"
          ? <Files key="files" top={top} items={shownFiles} total={files.value?.total} server={server} now={now} checking={checking} unavailable={unavailable && !shownFiles} />
          : <Meetings key="meetings" top={top} meetings={shownMeetings} serverKey={key} online={!offline} now={now} checking={checking} unavailable={unavailable && !shownMeetings} />;
      })()}
      <BehindBar />
      {lining ? <UnderBar><ProgressLine label={view === "files" ? "Updating your files" : "Updating your meetings"} /></UnderBar> : null}
      <LibraryNotice />
    </View>
  );
}

const VIEWABLE = new Set(["image", "video"]);

function Files({ top, items, total, server, now, checking, unavailable }: {
  top: ReactNode; items: LibraryItem[] | null; total: number | undefined; server: Server; now: number; checking: boolean; unavailable: boolean;
}) {
  const [who, setWho] = useState<Who>("all");
  const [typed, setTyped] = useState("");
  const search = useDeferredValue(typed.trim());
  const input = useRef<TextInputInstance>(null);
  const [width, setWidth] = useState(0);
  const content = Math.min(width, MAX_WIDTH) - 32;
  const columns = content >= 340 ? 3 : 2;
  const tile = Math.max(0, Math.floor((content - GAP * (columns - 1)) / columns));
  const sections = useMemo(() => {
    if (!items) return [];
    return byRecency(filesShown(items, who, search), now).map((group) => ({
      title: group.title, count: group.items.length,
      data: Array.from({ length: Math.ceil(group.items.length / columns) }, (_, row) => group.items.slice(row * columns, (row + 1) * columns)),
    }));
  }, [items, who, search, now, columns]);
  // A photo or video opens in the viewer, among the others shown here in the same order; anything else on its page.
  const viewable = useMemo(() => sections.flatMap((section) => section.data.flat()).filter((item) => VIEWABLE.has(kindOf(item.contentType, item.name))), [sections]);
  const open = useCallback((item: LibraryItem) => {
    const page = (id: string) => () => router.push({ pathname: "/file/[id]", params: { id } });
    const at = viewable.findIndex((shown) => shown.id === item.id);
    if (at < 0) { page(item.id)(); return; }
    openMedia(viewable.map((shown) => libraryItem(server, shown, page(shown.id))), at);
  }, [viewable, server]);
  const filtered = who !== "all" || Boolean(search);
  const none = items !== null && (total === 0 || (items.length === 0 && total === undefined));
  const clear = () => { setWho("all"); setTyped(""); };

  const scrollTo = useRef<(y: number) => void>(undefined);
  const { props: keepTop } = useKeepTop((y) => scrollTo.current?.(y));
  return (
    <Animated.View entering={FadeIn.duration(160)} style={{ flex: 1 }} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <SectionList
        testID="library-files" ref={(view) => { scrollTo.current = (y) => view?.getScrollResponder()?.scrollTo({ y, animated: false }); }} {...keepTop}
        contentInsetAdjustmentBehavior="automatic"
        sections={width ? sections : []}
        keyExtractor={(row) => row[0]!.id}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        initialNumToRender={6}
        contentContainerStyle={{ width: "100%", maxWidth: MAX_WIDTH, alignSelf: "center", paddingHorizontal: 16, paddingBottom: 112 }}
        ListHeaderComponent={
          <View className="gap-3">
            {top}
            <View className="flex-row">
              <SearchField inputRef={input} autoFocus={false} accessibilityLabel="Search your files" clearAccessibilityLabel="Clear search" placeholder="Search by name" value={typed} onChangeText={setTyped} />
            </View>
            <View accessibilityRole="radiogroup" accessibilityLabel="Who made it" className="flex-row flex-wrap gap-2">
              {WHO.map((option) => <Chip key={option.value} label={option.label} selected={who === option.value} onPress={() => setWho(option.value)} />)}
            </View>
          </View>
        }
        renderSectionHeader={({ section }) => <GroupHeader title={section.title} count={section.count} />}
        renderItem={({ item: row }) => (
          <View className="mb-4 flex-row" style={{ gap: GAP }}>
            {row.map((item) => <FileTile key={item.id} item={item} server={server} now={now} width={tile} onOpen={open} />)}
          </View>
        )}
        ListEmptyComponent={
          unavailable ? <EmptyState variant="plain" title="Can't show your files" detail="Perry can't show the Library right now. Try again in a moment." />
            : items === null ? checking ? <Text accessibilityLiveRegion="polite" className="px-2 pt-5 text-sm text-foreground-muted">Loading your files…</Text> : undefined
              : none ? <EmptyState variant="plain" title="No files yet" detail="What you send Perry and what it makes show here." />
                : filtered ? <EmptyState variant="plain" title="Nothing matches" detail={search ? `No file's name has “${search}”.` : "No files like that yet."} action={<Button label="Clear" tone="outline" onPress={clear} />} />
                  : undefined
        }
      />
    </Animated.View>
  );
}

/** What a day of the list, or the page of search results, holds as one row of the section list. */
type MeetingsRow = { meetings: MeetingSummary[] } | { hits: MeetingHit[] };

function Meetings({ top, meetings, serverKey, online, now, checking, unavailable }: { top: ReactNode; meetings: MeetingSummary[] | null; serverKey: string; online: boolean; now: number; checking: boolean; unavailable: boolean }) {
  const [typed, setTyped] = useState("");
  const search = useDeferredValue(typed.trim().toLowerCase());
  // Perry is asked what the notes and transcript say once typing has paused; its answers are held only while the box has words.
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettled(typed.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const found = useMeetingSearch(serverKey, settled, online);
  const { hits } = found;
  const asking = typed.trim().length >= SEARCH_MIN;
  const input = useRef<TextInputInstance>(null);
  const days = useMemo(() => {
    if (!meetings) return [];
    const found = search ? meetings.filter((meeting) => meeting.title.toLowerCase().includes(search)) : meetings;
    return meetingDays(found, now).map((group) => ({ title: group.day, count: group.meetings.length, data: [{ meetings: group.meetings }] as MeetingsRow[] }));
  }, [meetings, now, search]);
  const sections = !hits ? days : hits.length ? [{ title: hits.length === 1 ? "1 meeting" : `${hits.length}${found.more ? "+" : ""} meetings`, count: hits.length, data: [{ hits }] as MeetingsRow[] }] : [];
  const open = useCallback((meeting: MeetingSummary) => router.push({ pathname: "/meeting/[id]", params: { id: meeting.id } }), []);
  const openHit = useCallback((id: string) => router.push({ pathname: "/meeting/[id]", params: { id } }), []);
  const openAt = useCallback((id: string, startMs: number) => router.push({ pathname: "/meeting/[id]/transcript", params: { id, at: String(startMs) } }), []);
  const scrollTo = useRef<(y: number) => void>(undefined);
  const { props: keepTop } = useKeepTop((y) => scrollTo.current?.(y));
  return (
    <Animated.View entering={FadeIn.duration(160)} style={{ flex: 1 }}>
    <SectionList
      testID="library-meetings" ref={(view) => { scrollTo.current = (y) => view?.getScrollResponder()?.scrollTo({ y, animated: false }); }} {...keepTop}
      contentInsetAdjustmentBehavior="automatic"
      sections={sections}
      keyExtractor={(row) => "hits" in row ? "hits" : row.meetings[0]!.id}
      stickySectionHeadersEnabled={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerStyle={{ width: "100%", maxWidth: MAX_WIDTH, alignSelf: "center", paddingHorizontal: 16, paddingBottom: 112 }}
      ListHeaderComponent={
        <View className="gap-3">
          {top}
          {meetings?.length ? (
            <View className="flex-row">
              <SearchField inputRef={input} autoFocus={false} accessibilityLabel="Search your meetings" clearAccessibilityLabel="Clear search" placeholder={online ? "Search titles, notes and what was said" : "Search by title"} value={typed} onChangeText={setTyped} />
            </View>
          ) : null}
          {asking && (found.failed || found.unsupported || !online) ? <Text accessibilityLiveRegion="polite" className="px-2 text-sm text-foreground-muted">{found.unsupported ? "Update Perry on your computer to search notes and transcripts. Titles only for now." : !online ? "Perry is out of reach, so this searches titles only." : "Couldn't search Perry just now. Showing title matches."}</Text> : null}
        </View>
      }
      renderSectionHeader={({ section }) => <GroupHeader title={section.title} count={section.count} />}
      renderItem={({ item: row }) => (
        <View className="overflow-hidden border-continuous bg-grouped-card" style={{ borderRadius: MOBILE_SHAPE.group.ios }}>
          {"hits" in row
            ? row.hits.map((hit, index) => <HitRow key={hit.id} hit={hit} q={settled} first={index === 0} onOpen={openHit} onOpenAt={openAt} />)
            : row.meetings.map((meeting, index) => <MeetingRow key={meeting.id} meeting={meeting} first={index === 0} onOpen={open} />)}
        </View>
      )}
      ListFooterComponent={hits && found.more ? <View className="pt-3"><Button label="Show more" tone="outline" disabled={found.loading} onPress={found.showMore} /></View> : undefined}
      ListEmptyComponent={hits && !hits.length ? <EmptyState variant="plain" title="Nothing found" detail={`No meeting has “${settled}” in its title, notes or transcript.`} action={<Button label="Clear" tone="outline" onPress={() => setTyped("")} />} /> :
        unavailable ? <EmptyState variant="plain" title="Can't show your meetings" detail="Perry can't show your meetings right now. Try again in a moment." />
          : meetings === null ? checking ? <Text accessibilityLiveRegion="polite" className="px-2 pt-5 text-sm text-foreground-muted">Loading your meetings…</Text> : undefined
            : meetings.length && search ? <EmptyState variant="plain" title="Nothing matches" detail={`No meeting's title has “${typed.trim()}”.`} action={<Button label="Clear" tone="outline" onPress={() => setTyped("")} />} />
              : <EmptyState variant="plain" title="No meetings yet" detail="Record one here with the phone's microphone, or let the desktop pet take notes of a call." />
      }
    />
    </Animated.View>
  );
}

/** The time now by Perry's clock, every minute while the tab is in focus, and at once when it comes back into focus. */
function useClock(focused: boolean): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (!focused) return;
    setNow(serverNow());
    const timer = setInterval(() => setNow(serverNow()), CLOCK_MS);
    return () => clearInterval(timer);
  }, [focused]);
  return now;
}
