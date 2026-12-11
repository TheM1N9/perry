/**
 * A meeting's notes, as the desktop's meeting page shows them (components/dashboard/screens/meetings.tsx,
 * MeetingDetail): its title (renamed in place), when and how long, what went wrong with the recording, the summary,
 * the action items (each can go onto the to-do list, as the desktop's Add to to-dos), the owner's own notes, and the
 * transcript behind "Transcript", on a page of its own. The header's menu renames and deletes it, Delete asked first.
 *
 * "Ask about this meeting…" at the bottom asks Perry in a new chat, as the desktop's Ask Perry does: the chat starts
 * with the desktop's words, which have Perry read the transcript and notes first, then the question, and the answer
 * comes in that chat, which opens. It goes through the outbox, so it is sent once even if the connection drops.
 *
 * It paints at once from the notes kept on the phone for the meetings opened last (src/library/cache.ts), or else
 * the kept meeting list's title and time, while Perry answers; offline, the kept notes show read only, with Rename,
 * Delete, Add to to-dos and Ask off until Perry is back. A "Meeting notes ready" notification opens this page.
 */
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, TextInput, View, type TextInputInstance } from "react-native";
import { KeyboardAvoidingView, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useConvex, useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { MeetingSummary, MeetingView } from "@/convex/meetings";
import { clockOf } from "@/convex/lib/meetings";
import { errorText, fullDate } from "@/lib/format";
import { useAsk } from "~/board/ask";
import { outboxFor, useOutbox } from "~/chats/outbox";
import { forgetMeetingPage, keepMeetingPage, readKeptMeetingPage, readKeptMeetings, type KeptMeetingPage } from "~/library/cache";
import { meetingWhen, MEETING_STATUS } from "~/library/list";
import { MeetingMenu } from "~/library/meeting-menu";
import { usePerry } from "~/perry/provider";
import { useUnsent } from "~/perry/unsent";
import { AppActivityIndicator } from "~/t3/components/ui/AppActivityIndicator";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { Button } from "~/t3/components/ui/Button";
import { EmptyState } from "~/t3/components/ui/EmptyState";
import { ListRowLayout } from "~/t3/components/ui/ListRowLayout";
import { ListSection } from "~/t3/components/ui/ListSection";
import { RowPressable } from "~/t3/components/ui/RowPressable";
import { MOBILE_SHAPE } from "~/t3/lib/designTokens";
import { useMarkdownStyles } from "~/t3/features/threads/ThreadFeed";
import { MobileEnrichedMarkdownText } from "~/t3/native/EnrichedMarkdownText";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { font } from "~/theme";
import { ConnectionBanner, Empty } from "~/ui";
import { useSteady } from "~/ui/steady";

export { ScreenError as ErrorBoundary } from "~/ui";

/** A write-up this long under way is waiting for an engine, and says so (the desktop's five minutes). */
const WAITING_MS = 5 * 60_000;

export default function MeetingPage() {
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const { session, connection } = usePerry();
  const { key, serverId } = session!.server;
  const offline = connection.status !== "online";
  const view = useOptionalQuery(api.meetings.get, { key, id });
  const [kept, setKept] = useState<{ summary: MeetingSummary | null; page: KeptMeetingPage | null } | undefined>(undefined);
  useEffect(() => {
    let current = true;
    void Promise.all([readKeptMeetings(serverId), readKeptMeetingPage(serverId, id)]).then(([meetings, page]) => {
      if (current) setKept({ summary: meetings?.find((meeting) => meeting.id === id) ?? null, page });
    });
    return () => { current = false; };
  }, [serverId, id]);
  const fresh = view.value;
  // A written-up meeting's notes and transcript are kept for next time and for offline; one still recording or being
  // written isn't, as it is about to change.
  const settled = fresh && (fresh.status === "done" || fresh.status === "failed") ? fresh : null;
  const transcript = useOptionalQuery(api.meetings.transcript, settled ? { key, id } : "skip");
  useEffect(() => { if (settled) keepMeetingPage(serverId, id, { meeting: settled }); }, [settled, serverId, id]);
  useEffect(() => { if (settled && transcript.value) keepMeetingPage(serverId, id, { transcript: transcript.value }); }, [settled, transcript.value, serverId, id]);
  useEffect(() => { if (fresh === null) forgetMeetingPage(serverId, id); }, [fresh, serverId, id]);
  const meeting = fresh ?? (fresh === null ? undefined : kept?.page?.meeting);

  if (meeting) return <MeetingDetail key={meeting.id} meeting={meeting} serverKey={key} serverId={serverId} offline={offline} asSeen={!fresh} unreachable={offline || view.unavailable} />;
  return (
    <View className="flex-1 bg-screen">
      <Stack.Screen options={{ title: "" }} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="w-full max-w-[640px] self-center gap-4 px-4 pb-12 pt-3">
        <ConnectionBanner />
        {fresh === null ? <Empty title="This meeting isn't here" message="It may have been deleted." />
          : kept?.summary ? (
            <View className="gap-1.5">
              <Text className="font-t3-bold text-xl text-foreground">{kept.summary.title}</Text>
              <Text className="text-sm text-foreground-muted">{meetingWhen(kept.summary)}</Text>
              {offline || view.unavailable ? <Text className="pt-3 text-sm text-foreground-muted">Can't reach Perry. The notes show here once Perry is back.</Text> : null}
            </View>
          )
            : kept && !kept.summary && (offline || view.unavailable) ? <Empty title="Can't open this meeting" message="Can't reach Perry, and this meeting isn't in the list kept on this phone." />
              : null}
      </ScrollView>
    </View>
  );
}

function MeetingDetail({ meeting, serverKey: key, serverId, offline: disconnected, asSeen, unreachable }: {
  meeting: MeetingView; serverKey: string; serverId: string; offline: boolean; asSeen: boolean; unreachable: boolean;
}) {
  // The kept copy, until Perry answers (or while it can't): read only.
  const offline = disconnected || asSeen;
  const theme = useUniwindTheme();
  const markdown = useMarkdownStyles().assistant.nativeTextStyle;
  const rename = useMutation(api.meetings.rename);
  const add = useMutation(api.meetings.addAction);
  const remove = useMutation(api.meetings.remove);
  const [ask, sheet] = useAsk();
  const [title, setTitle] = useState(meeting.title);
  useUnsent(title === meeting.title ? "" : title);
  const [said, setSaid] = useState<string | null>(null);
  const titleBox = useRef<TextInputInstance>(null);
  const editing = useRef(false);
  // Typed in since the box took focus: only then is a rename sent, so a tap in and out keeps another device's rename.
  const edited = useRef(false);
  const [dock, setDock] = useState(0);
  // Another device's rename shows here, unless the title is being typed.
  useEffect(() => { if (!editing.current) setTitle(meeting.title); }, [meeting.title]);

  const live = meeting.status === "listening" || meeting.status === "asked";
  const writing = meeting.status === "writing";
  const waiting = useWaiting(writing ? meeting.writingSince : undefined);

  const commitTitle = () => {
    editing.current = false;
    const typed = edited.current;
    edited.current = false;
    const next = title.trim();
    if (!typed || !next || next === meeting.title) { setTitle(meeting.title); return; }
    void rename({ key, id: meeting.id, title: next }).catch((cause: unknown) => { setTitle(meeting.title); setSaid(`Couldn't rename it: ${errorText(cause)}`); });
  };
  const askDelete = () => ask({
    title: `Delete “${meeting.title}”?`,
    message: "Its notes and transcript are deleted. To-dos you added stay.",
    choice: { label: "Delete", destructive: true },
    onChoose: () => {
      void remove({ key, id: meeting.id }).then(() => { forgetMeetingPage(serverId, meeting.id); router.back(); }, (cause: unknown) => setSaid(`Couldn't delete it: ${errorText(cause)}`));
    },
  });

  const status = MEETING_STATUS[meeting.status];
  return (
    <View className="flex-1 bg-screen">
      <Stack.Screen options={{ title: "", headerRight: () => <MeetingMenu disabled={offline} onRename={() => titleBox.current?.focus()} onDelete={askDelete}
    onFollowUp={meeting.status === "done" ? () => router.push({ pathname: "/meeting/[id]/follow-up", params: { id: meeting.id } }) : undefined} /> }} />
      <KeyboardColumn>
        <ScrollView testID="meeting-page" contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
          contentContainerClassName="w-full max-w-[640px] self-center gap-5 px-4 pt-3" contentContainerStyle={{ paddingBottom: dock + 24 }}>
          <ConnectionBanner />
          <View className="gap-1.5">
            <TextInput ref={titleBox} testID="meeting-title" accessibilityLabel="Meeting title" value={title} maxLength={160} editable={!offline}
              onFocus={() => { editing.current = true; edited.current = false; }} onChangeText={(text) => { edited.current = true; setTitle(text); }} onBlur={commitTitle} onSubmitEditing={() => titleBox.current?.blur()}
              returnKeyType="done" submitBehavior="blurAndSubmit" multiline={false}
              style={{ ...font("bold"), fontSize: 26, letterSpacing: -0.4, color: theme["--color-foreground"], paddingVertical: 2, ...(Platform.OS === "web" ? { outlineStyle: "none" } as object : {}) }} />
            <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
              <Text className="text-sm tabular-nums text-foreground-muted">{meetingWhen(meeting)}</Text>
              {status && meeting.status !== "done" ? <Text className={`text-sm ${meeting.status === "failed" ? "font-t3-medium text-warning-foreground" : "text-primary-text"}`}>· {status}</Text> : null}
            </View>
          </View>
          {asSeen && unreachable ? <Text className="text-sm text-foreground-muted">Can't reach Perry. These are the notes as last seen, and nothing can be changed until Perry is back.</Text> : null}
          {said ? <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{said}</Text> : null}
          <Warnings meeting={meeting} />
          {live ? (
            <Text className="text-sm text-foreground-muted">Recording on your computer. Perry writes the notes when the call ends.</Text>
          ) : writing ? (
            <View accessibilityRole="progressbar" accessibilityLabel="Writing your notes" className="flex-row items-start gap-3 border-continuous bg-grouped-card px-4 py-4" style={{ borderRadius: MOBILE_SHAPE.group.ios }}>
              <AppActivityIndicator colorClassName="accent-icon-muted" />
              <Text className="min-w-0 flex-1 text-sm text-foreground">{waiting ? "This is taking longer than usual. Perry needs a connected engine to write it, and will finish as soon as one is free." : "Writing your notes. Usually under a minute."}</Text>
            </View>
          ) : meeting.summary.trim() ? (
            <View testID="meeting-summary"><MobileEnrichedMarkdownText markdown={meeting.summary} textStyle={markdown} /></View>
          ) : <EmptyState variant="plain" title="No summary yet" detail="Your transcript is still here." />}
          {!live && meeting.actions.length ? (
            <View testID="meeting-actions" className="gap-2">
              <Text accessibilityRole="header" textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">Action items</Text>
              <View className="overflow-hidden border-continuous bg-grouped-card" style={{ borderRadius: MOBILE_SHAPE.group.ios }}>
                {meeting.actions.map((action, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- addAction names an item by its place in the write-up
                  <ActionItem key={index} first={index === 0} text={action.text} owner={action.owner} quote={action.quote} at={action.at} added={action.added} disabled={offline}
                    onAdd={() => add({ key, id: meeting.id, index })}
                    onShow={action.at === undefined ? undefined : () => router.push({ pathname: "/meeting/[id]/transcript", params: { id: meeting.id, at: String(action.at) } })} />
                ))}
              </View>
            </View>
          ) : null}
          {!live && meeting.thoughts.trim() ? (
            <View className="gap-2">
              <Text accessibilityRole="header" textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">Your notes</Text>
              <MobileEnrichedMarkdownText markdown={meeting.thoughts} textStyle={markdown} />
            </View>
          ) : null}
          <ListSection>
            <RowPressable testID="meeting-transcript" accessibilityRole="button" accessibilityLabel="Transcript" accessibilityHint="Opens what was said"
              onPress={() => router.push({ pathname: "/meeting/[id]/transcript", params: { id: meeting.id } })} className="bg-grouped-card">
              <ListRowLayout icon="text.alignleft" label="Transcript"
                accessory={<SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon-subtle" type="monochrome" weight="semibold" />} />
            </RowPressable>
          </ListSection>
        </ScrollView>
        <AskBar meeting={meeting} disabled={offline} onHeight={setDock} />
      </KeyboardColumn>
      {sheet}
    </View>
  );
}

/** Problems with the recording, one line each, above the notes (the desktop's Warnings). */
function Warnings({ meeting }: { meeting: MeetingView }) {
  const lines = [
    meeting.error,
    meeting.droppedMs ? `Transcription fell behind. About ${clockOf(meeting.droppedMs)} of audio is missing.` : undefined,
    meeting.heard && !meeting.heard.system ? "Microphone only: the computer’s sound could not be captured." : undefined,
    meeting.heard && !meeting.heard.mic ? "Computer sound only: the microphone could not be captured." : undefined,
  ].filter((line): line is string => Boolean(line));
  if (!lines.length) return null;
  return (
    <View accessibilityRole="alert" className="gap-1.5">
      {lines.map((line) => (
        <View key={line} className="flex-row items-start gap-2">
          <SymbolView name="exclamationmark.triangle" size={14} tintColorClassName="accent-warning-foreground" type="monochrome" />
          <Text className="min-w-0 flex-1 text-sm text-foreground">{line}</Text>
        </View>
      ))}
    </View>
  );
}

function ActionItem({ text, owner, quote, at, added, first, disabled, onAdd, onShow }: { text: string; owner?: string; quote?: string; at?: number; added: boolean; first: boolean; disabled: boolean; onAdd: () => Promise<unknown>; onShow?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <>
    {first ? null : <View className="ml-4 h-px bg-border-subtle" />}
    <View testID="meeting-action" className="gap-2 px-4 py-3.5">
      <View className="flex-row items-start gap-3">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text selectable className="text-base text-foreground">{text}</Text>
          {owner ? <Text className="text-sm text-foreground-muted">{owner}</Text> : null}
          {quote ? <Text selectable className="text-sm italic text-foreground-muted">“{quote}”</Text> : null}
          {onShow && at !== undefined ? <Pressable accessibilityRole="button" accessibilityLabel={`Show in the transcript at ${clockOf(at)}`} onPress={onShow} hitSlop={8} className="min-h-[32px] self-start justify-center">
            <Text className="text-sm tabular-nums text-primary-text">{clockOf(at)} in the transcript</Text>
          </Pressable> : null}
        </View>
        <Button label={added ? "Added" : "Add to to-dos"} accessibilityLabel={added ? `Added to to-dos: ${text}` : `Add to to-dos: ${text}`} tone={added ? "text" : "outline"} size="compact"
          loading={busy} disabled={added || disabled}
          onPress={() => {
            setBusy(true);
            setFailed(null);
            void onAdd().catch((cause: unknown) => setFailed(errorText(cause))).finally(() => setBusy(false));
          }} />
      </View>
      {failed ? <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{failed}</Text> : null}
    </View>
    </>
  );
}

/** Whether a write-up started then has gone on longer than one takes; checked again when that time comes. */
function useWaiting(since: number | undefined): boolean {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === undefined) return;
    const left = since + WAITING_MS - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), left + 1);
    return () => clearTimeout(timer);
  }, [since]);
  return since !== undefined && Math.max(now, Date.now()) - since > WAITING_MS;
}

/** The page above the keyboard on a phone; a browser has no keyboard to make room for. */
function KeyboardColumn({ children }: { children: ReactNode }) {
  if (Platform.OS === "web") return <View style={{ flex: 1 }}>{children}</View>;
  // Under the navigation bar: where the view sits is measured, so the Ask bar lands right above the keyboard.
  return <KeyboardAvoidingView automaticOffset behavior="padding" style={{ flex: 1 }}>{children}</KeyboardAvoidingView>;
}

/**
 * "Ask about this meeting…": a new chat with the desktop's Ask Perry words (naming the meeting by its title and when,
 * its id last) and the question, sent through the outbox
 * (src/chats/outbox.ts); once Perry has made the chat, it opens, and the answer comes there.
 */
function AskBar({ meeting, disabled, onHeight }: { meeting: MeetingView; disabled: boolean; onHeight: (height: number) => void }) {
  const { session } = usePerry();
  const theme = useUniwindTheme();
  const insets = useSafeAreaInsets();
  const outbox = outboxFor(session!.server, useConvex());
  const outgoing = useOutbox(outbox);
  const [text, setText] = useState("");
  useUnsent(text);
  const [asking, setAsking] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const shownAsking = useSteady(asking !== null);
  const { progress } = useReanimatedKeyboardAnimation();
  // The home indicator's room goes while the keyboard is up.
  const padding = useAnimatedStyle(() => ({ paddingBottom: 8 + insets.bottom * (1 - progress.value) }));

  // Whether the outbox has listed the question yet: one that leaves it after that was sent.
  const seen = useRef(false);
  useEffect(() => {
    if (!asking) return;
    const item = outgoing.find((entry) => entry.requestId === asking);
    if (item) seen.current = true;
    if (item?.chatId) {
      setAsking(null);
      setText("");
      router.push({ pathname: "/chat/[id]", params: { id: item.chatId } });
    } else if (item?.stage === "failed" && !item.transient) {
      // A new chat that never became one is taken back, and the question stays in the field to try again. One cut off
      // by the connection stays asking: the outbox sends it again once Perry is back.
      outbox.discard(asking);
      setAsking(null);
      setFailed(item.error ? `Couldn't ask: ${item.error}` : "Couldn't ask. Try again.");
    } else if (!item && seen.current) {
      setAsking(null);
      setText("");
    }
  }, [asking, outgoing, outbox]);

  const question = text.trim();
  const send = () => {
    if (!question || asking || disabled) return;
    setFailed(null);
    seen.current = false;
    const requestId = outbox.send({
      chatId: null, files: [], duringReply: false,
      // The meeting first, by its title and when, so the chat's title reads at a glance, then the question; last, its id,
      // which Perry opens it by (read_meeting_transcript): no hidden context reaches the engine, and list_meetings shows
      // only the newest.
      text: `“${meeting.title}” (${fullDate(meeting.startedAt)}): ${question}\n\nRead this meeting's transcript and notes first. (Meeting id: ${meeting.id})`,
    });
    setAsking(requestId);
  };

  return (
    <Animated.View testID="meeting-ask" onLayout={(event) => onHeight(event.nativeEvent.layout.height)}
      style={[{ backgroundColor: theme["--color-screen"] }, Platform.OS === "web" ? { paddingBottom: 8 } : padding]}>
      <View className="w-full max-w-[640px] gap-1.5 self-center px-4 pt-2">
        {failed ? <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">{failed}</Text> : null}
        {shownAsking ? <Text accessibilityLiveRegion="polite" className="px-1 text-sm text-foreground-muted">Asking Perry…</Text> : null}
        {/* T3's composer: one rounded field on its surface, the round send button inside it. */}
        <View className="min-h-[52px] flex-row items-center gap-2 rounded-[26px] border border-composer-border bg-composer-surface pl-4 pr-1.5">
          <TextInput value={text} onChangeText={setText} editable={!disabled && !asking} placeholder={disabled ? "Ask when Perry is back" : "Ask about this meeting…"}
            accessibilityLabel="Ask about this meeting" returnKeyType="send" submitBehavior="blurAndSubmit" onSubmitEditing={send}
            placeholderTextColor={theme["--color-foreground-muted"]} cursorColor={theme["--color-focus"]} selectionColor={theme["--color-focus"]}
            style={{ flex: 1, minHeight: 48, fontSize: 16, ...font("regular"), color: theme["--color-foreground"], ...(Platform.OS === "web" ? { outlineStyle: "none" } as object : {}) }} />
          <Pressable accessibilityRole="button" accessibilityLabel="Ask" disabled={!question || Boolean(asking) || disabled} onPress={send} hitSlop={6}
            className={`size-10 items-center justify-center rounded-full ${question && !asking && !disabled ? "bg-primary" : "bg-subtle-strong"}`}>
            <SymbolView name="arrow.up" size={17} weight="bold" tintColorClassName={question && !asking && !disabled ? "accent-primary-foreground" : "accent-icon-subtle"} type="monochrome" />
          </Pressable>
        </View>
      </View>
    </Animated.View>
  );
}
