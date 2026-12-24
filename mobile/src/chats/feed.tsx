/**
 * A chat's messages, as T3 Code's ThreadFeed draws a thread (src/t3/features/threads/ThreadFeed.tsx): the owner's
 * bubbles, Perry's replies in markdown, the run fold above each reply, the reply being written, and what went
 * wrong. The list starts at the newest and follows it while it is in view; older pages load on scrolling up, and
 * what is on screen stays put as they come in.
 */
import { createContext, memo, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Keyboard, Linking, Platform, Pressable, useColorScheme, useWindowDimensions, View, type GestureResponderEvent } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { useConnection, useMutation, useOptionalQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ChatAgent, ChatMessage, Work } from "@/convex/dashboard";
import { turnErrorCopy } from "@/lib/turn-errors";
import { hasVisual, splitVisuals, visualTitle } from "@/lib/visual";
import { serverNow } from "~/perry/clock";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { CopyTextButton } from "~/t3/features/threads/CopyTextButton";
import {
  AssistantMessageRow, FEED_PADDING_TOP, RunFoldRow, RunFoldWorking, useMarkdownStyles, UserMessageRow, type MarkdownStyleSets,
} from "~/t3/features/threads/ThreadFeed";
import { ThreadThinkingRow } from "~/t3/features/threads/thread-work-log";
import { THREAD_FEED_MAINTAIN_SCROLL_AT_END, THREAD_FEED_MAINTAIN_SCROLL_AT_END_THRESHOLD } from "~/t3/features/threads/threadFeedEndFollow";
import { MobileEnrichedMarkdownText } from "~/t3/native/EnrichedMarkdownText";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { AudioChip, Collage, DocChip, openDocument, RemovedChip } from "~/media/collage";
import { chatItem, openMedia, phoneItem, type MediaItem } from "~/media/media";
import { splitReply, resolveHref, type ChatFile, type Reply } from "~/media/reply";
import { Picture } from "~/ui/picture";
import { FeedList, type FeedListRef } from "./feed-list";
import { deliveryLabel, outgoingLabel, useThrottled, when } from "./labels";
import { isWaiting, type Outgoing } from "./outbox";
import { useVisibleSecondClock } from "~/t3/features/threads/use-visible-second-clock";
import { took, useWorkRowSizing, WorkFold } from "./work";
import { AgentRow } from "./agent-row";

/** The server's live text stops growing here (convex/lib/turn-stream.ts, STREAM_LIMIT). */
const STREAM_LIMIT = 100_000;
export const STOPPED = "Stopped before it finished.";
/** The widest the messages get, as the old list had it; T3's side padding outside it. */
const CONTENT_MAX_WIDTH = 720;
const SIDE_PADDING = 16;
/** A tap moves less than this; more is a scroll. */
const TAP_SLOP = 8;
/** If end following stalls short of the end, the list shows anyway after this long (T3's landing fallback). */
const LANDING_FALLBACK_MS = 1000;

export type Server = { url: string; key: string };
type Attachment = ChatMessage["attachments"][number];
type Shown = { screenshot?: Attachment["screenshot"]; url: string; fileName: string; contentType: string; removed?: boolean; local?: boolean; voice?: boolean };

export type Entry =
  /** `terminal`: the last of its run's replies, which carries Copy, Share and the time (T3's terminal message). `still`: a reply whose words were on screen as it was written. */
  | { kind: "message"; key: string; message: ChatMessage; terminal?: boolean; still?: boolean }
  | { kind: "outgoing"; key: string; outgoing: Outgoing }
  | { kind: "work"; key: string; work: Work }
  /** An agent the chat started, where it was started: after its turn's fold, above the reply. */
  | { kind: "agent"; key: string; agent: ChatAgent }
  /** `after`: the last reply saved since the first run seen here. */
  | { kind: "live"; key: string; id: Id<"conversations">; since?: number; after?: string }
  | { kind: "failure"; key: string; failure: { error?: string; errorCode?: string } };

/**
 * LegendList estimates a row it has not measured from the average of its type. Messages of one length class share
 * a type; from about 4,000 characters up, heights differ too much for an average, so each message is its own type
 * (T3's getItemType, MessagesTimeline.tsx), which stops the scroll jumps and re-layout loops a bad estimate causes.
 */
export function feedItemType(entry: Entry): string {
  if (entry.kind !== "message" && entry.kind !== "outgoing") return entry.kind;
  const [role, length] = entry.kind === "message" ? [entry.message.role, entry.message.text.length] : ["user", entry.outgoing.text.length];
  const bucket = Math.max(0, Math.floor(Math.log2(length / 1000)));
  return bucket < 2 ? `message:${role}:${bucket}` : `message:${entry.key}`;
}

/** The files on the computer the open chat can show (dashboard.getChatFiles), for Perry's media in its replies. */
const ChatFiles = createContext<readonly ChatFile[]>([]);
const NO_FILES: readonly ChatFile[] = [];

/** Memoized: the chat screen redraws for its keyboard, composer and docks, and the list needs none of that. */

export const ChatFeed = memo(function ChatFeed({ chatKey, entries, server, files = NO_FILES, onRetry, onDiscard, header, onAtEndChange, onStartReached,
  contentInsetEndAdjustment, keyboardOffset, freeze, listRef }: {
  /** The chat: a new one starts a new list. */
  chatKey: string;
  entries: Entry[];
  server: Server;
  files?: readonly ChatFile[];
  onRetry: (requestId: string) => void;
  onDiscard: (requestId: string) => void;
  /** Above the oldest message: "Loading earlier messages…" or "The start of this chat". */
  header: string | null;
  /** Whether the newest is in view, or being followed (T3's isAtEnd || isFollowingEnd). */
  onAtEndChange: (atEnd: boolean) => void;
  /** Scrolled up to the oldest message on screen: time for the page before it. */
  onStartReached: () => void;
  contentInsetEndAdjustment?: SharedValue<number>;
  keyboardOffset?: number;
  freeze: SharedValue<boolean>;
  listRef: { current: FeedListRef | null };
}) {
  const markdownStyles = useMarkdownStyles();
  const { width } = useWindowDimensions();
  const sidePadding = Math.max(SIDE_PADDING, (width - CONTENT_MAX_WIDTH) / 2);
  const contentWidth = Math.max(0, width - sidePadding * 2);
  const userBubbleMaxWidth = contentWidth * 0.85;

  // T3: the list reports ready while rows measured during its first scroll can leave it short of the end, so it
  // stays hidden until it lands there (or the fallback passes).
  const [landedKey, setLandedKey] = useState<string | null>(null);
  const settling = entries.length > 0 && landedKey !== chatKey;
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const latest = useRef({ settling, chatKey, ready: readyKey === chatKey, onAtEndChange });
  latest.current = { settling, chatKey, ready: readyKey === chatKey, onAtEndChange };
  const fallback = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(fallback.current), []);

  // The list's end state, reported as it changes (and once more when it has landed, which may be short of the end);
  // the listeners go with the list.
  useEffect(() => {
    const state = listRef.current?.getState();
    if (!state) return;
    const report = () => {
      const now = listRef.current?.getState();
      if (!now) return;
      const { settling, chatKey, ready } = latest.current;
      if (settling && ready && (now.distanceFromEnd <= 2 || !now.isFollowingEnd)) setLandedKey(chatKey);
      // Offset 0 before the first positioning, and the gaps while rows measure in, are not leaving the end.
      latest.current.onAtEndChange(settling || now.isAtEnd || now.isFollowingEnd);
    };
    report();
    const stops = [
      state.listen("isAtEnd", report),
      state.listen("isFollowingEnd", report),
      state.listen("totalSize", report),
      state.listen("footerSize", report),
      state.listen("headerSize", report),
    ];
    return () => { for (const stop of stops) stop(); };
  }, [listRef, chatKey, readyKey, settling]);

  // A tap on the messages, not a scroll, puts the keyboard away (T3's feed touch).
  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (event: GestureResponderEvent) => { touch.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY }; };
  const onTouchMove = (event: GestureResponderEvent) => {
    const start = touch.current;
    if (start && Math.hypot(event.nativeEvent.pageX - start.x, event.nativeEvent.pageY - start.y) > TAP_SLOP) touch.current = null;
  };
  const onTouchEnd = () => { if (touch.current) Keyboard.dismiss(); touch.current = null; };

  const renderItem = ({ item }: { item: Entry }) => (
    <FeedRow entry={item} server={server} markdownStyles={markdownStyles} userBubbleMaxWidth={userBubbleMaxWidth} onRetry={onRetry} onDiscard={onDiscard} />
  );

  return (
    <ChatFiles.Provider value={files}>
    <View style={{ flex: 1 }} onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}>
      <FeedList
        ref={listRef}
        dataKey={chatKey}
        style={settling ? { flex: 1, opacity: 0 } : { flex: 1 }}
        // RN 0.81+ drops inset-area touches (facebook/react-native#54123), making blank post-send space unscrollable.
        applyWorkaroundForContentInsetHitTestBug
        contentInsetAdjustmentBehavior="never"
        {...(contentInsetEndAdjustment ? { contentInsetEndAdjustment } : {})}
        {...(keyboardOffset !== undefined ? { keyboardOffset } : {})}
        freeze={freeze}
        maintainScrollAtEnd={THREAD_FEED_MAINTAIN_SCROLL_AT_END}
        maintainScrollAtEndThreshold={THREAD_FEED_MAINTAIN_SCROLL_AT_END_THRESHOLD}
        // Older pages join the start, and what is on screen stays where it is (E28).
        maintainVisibleContentPosition
        data={entries}
        keyExtractor={(entry) => entry.key}
        getItemType={feedItemType}
        renderItem={renderItem}
        drawDistance={500}
        keyboardShouldPersistTaps="always"
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "none"}
        // Android scrolls a tapped selectable message into view when it takes focus, which reads as a user scroll.
        scrollsChildToFocus={false}
        keyboardLiftBehavior="whenAtEnd"
        estimatedItemSize={180}
        alignItemsAtEnd
        initialScrollAtEnd
        // None while settling: a start reported then would count as handled, and the list would not report it again
        // when scrolled up to it straight from the end (a chat held in memory has its messages at once, warm.ts).
        onStartReached={settling ? undefined : () => onStartReached()}
        onStartReachedThreshold={0.5}
        onReady={() => {
          setReadyKey(chatKey);
          clearTimeout(fallback.current);
          const key = chatKey;
          fallback.current = setTimeout(() => setLandedKey(key), LANDING_FALLBACK_MS);
        }}
        ListHeaderComponent={header ? <Text className="py-3 text-center text-sm text-foreground-muted">{header}</Text> : null}
        contentContainerStyle={{
          paddingTop: FEED_PADDING_TOP,
          paddingLeft: sidePadding,
          paddingRight: sidePadding,
          // On the web the composer is under the list, not over it.
          ...(contentInsetEndAdjustment ? {} : { paddingBottom: 12 }),
        }}
      />
    </View>
    </ChatFiles.Provider>
  );
});

const FeedRow = memo(function FeedRow({ entry, server, markdownStyles, userBubbleMaxWidth, onRetry, onDiscard }: {
  entry: Entry; server: Server; markdownStyles: MarkdownStyleSets; userBubbleMaxWidth: number;
  onRetry: (requestId: string) => void; onDiscard: (requestId: string) => void;
}) {
  switch (entry.kind) {
    case "message": return <MessageRow message={entry.message} terminal={entry.terminal ?? true} still={entry.still ?? false} server={server} markdownStyles={markdownStyles} userBubbleMaxWidth={userBubbleMaxWidth} />;
    case "outgoing": return <OutgoingRow item={entry.outgoing} markdownStyles={markdownStyles} userBubbleMaxWidth={userBubbleMaxWidth} onRetry={onRetry} onDiscard={onDiscard} />;
    case "work": return <WorkFold work={entry.work} serverKey={server.key} />;
    case "agent": return <AgentRow agent={entry.agent} />;
    case "live": return <LiveReply server={server} id={entry.id} since={entry.since} after={entry.after} markdownStyles={markdownStyles} />;
    case "failure": return <TurnErrorRow {...entry.failure} />;
  }
});

const VOICE_NOTE = /^voice-note\.(m4a|ogg|webm)$/i;
/** How wide a message's collage is, at most. */
const COLLAGE_WIDTH = 264;
/** A message still on this phone: its files are on it too. */
const NO_SERVER: Server = { url: "", key: "" };

/** A message's files sorted for showing: photos and videos for the collage, then sounds, documents and removed ones. */
type Sorted = { media: MediaItem[]; keep: NonNullable<Shown["screenshot"]>[]; rest: Array<{ key: string; node: "audio" | "doc" | "plain" | "removed" | "summary"; item?: MediaItem; name: string; voice?: boolean; summary?: string }> };

function sortFiles(items: Shown[], server: Server): Sorted {
  const sorted: Sorted = { media: [], keep: [], rest: [] };
  const uriOf = (item: Shown) => item.local || !item.url.startsWith("/") ? item.url : `${server.url}${item.url}`;
  items.forEach((item, index) => {
    const key = `${index}:${item.url}`;
    if (item.removed) {
      sorted.rest.push(item.screenshot ? { key, node: "summary", name: item.fileName, summary: item.screenshot.summary } : { key, node: "removed", name: item.fileName, voice: item.voice || VOICE_NOTE.test(item.fileName) });
      return;
    }
    // Perry's own files only: an older Perry also lists those a reply links to, on any site, and the phone's key goes to Perry alone.
    if (!item.url || !(item.local || sameOrigin(uriOf(item), server.url))) {
      sorted.rest.push({ key, node: "plain", name: item.fileName });
      return;
    }
    const media = item.local ? phoneItem({ uri: item.url, name: item.fileName, contentType: item.contentType })
      : chatItem(server, { url: item.url, name: item.fileName, contentType: item.contentType, transient: Boolean(item.screenshot && !item.screenshot.kept) });
    const voice = item.voice || VOICE_NOTE.test(item.fileName);
    if (voice || media.kind === "audio") sorted.rest.push({ key, node: "audio", item: media, name: voice ? "Voice note" : item.fileName, voice });
    else if (media.kind === "image" || media.kind === "video") {
      sorted.media.push(media);
      if (item.screenshot && !item.screenshot.kept) sorted.keep.push(item.screenshot);
    } else sorted.rest.push({ key, node: "doc", item: media, name: item.fileName });
  });
  return sorted;
}

/** Photos and videos as one collage, on their own above the bubble (or under a reply); a screenshot not kept yet offers to keep it. */
function Media({ sorted, server, mine, width, onOpen }: { sorted: Sorted; server: Server; mine: boolean; width: number; onOpen?: (item: MediaItem) => void }) {
  const keep = useMutation(api.media.keepScreenshot);
  if (!sorted.media.length) return null;
  return (
    <View className={mine ? "items-end gap-1" : "mt-1 gap-1"}>
      <Collage items={sorted.media} width={width} align={mine ? "end" : "start"} onOpen={onOpen} />
      {sorted.keep.map((screenshot) => (
        <Pressable key={screenshot.id} accessibilityRole="button" className="py-2" onPress={() => {
          void keep({ key: server.key, id: screenshot.id }).catch(() => Alert.alert("Couldn't keep this screenshot."));
        }}>
          <Text className="text-sm text-foreground">Keep this one</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Whether `url` is on Perry's address (a string check: React Native's URL has no `origin`). */
function sameOrigin(url: string, base: string): boolean {
  const root = base.replace(/\/+$/, "");
  return url === root || url.startsWith(`${root}/`);
}

/** Sounds as players in place, any other file as a chip that opens it, a removed one struck through. */
function Files({ sorted, mine }: { sorted: Sorted; mine: boolean }) {
  if (!sorted.rest.length) return null;
  return (
    <View className={mine ? "gap-2" : "mt-1 gap-2"}>
      {sorted.rest.map((entry) => {
        switch (entry.node) {
          case "summary": return <Text key={entry.key} className="text-sm text-foreground-muted">Screenshot removed, summary: {entry.summary}</Text>;
          case "removed": return <RemovedChip key={entry.key} name={entry.voice ? "Voice note" : entry.name} mine={mine} />;
          case "audio": return <AudioChip key={entry.key} item={entry.item!} label={entry.name} mine={mine} />;
          case "doc": return <DocChip key={entry.key} item={entry.item!} mine={mine} />;
          case "plain": return (
            <View key={entry.key} accessible accessibilityLabel={entry.name} className={mine ? "flex-row items-center gap-2 self-end rounded-[14px] bg-user-bubble-foreground/10 px-3 py-2" : "flex-row items-center gap-2 self-start rounded-[14px] bg-subtle px-3 py-2"}>
              <SymbolView name="doc" size={15} tintColorClassName="accent-icon" type="monochrome" />
              <Text numberOfLines={1} className="shrink text-sm text-foreground">{entry.name}</Text>
            </View>
          );
        }
      })}
    </View>
  );
}

function shownOf(attachments: Attachment[]): Shown[] {
  return attachments.map((item) => ({ screenshot: item.screenshot, url: item.url, fileName: item.fileName, contentType: item.contentType, removed: item.removed }));
}

/** This phone's messages that came in on screen once already: the chat's own copy takes over without doing so again. The oldest go. */
const cameIn = new Set<string>();
const CAME_IN = 50;

/** One message from the history, or one the server lists as on its way. */
const MessageRow = memo(function MessageRow({ message, terminal, still, server, markdownStyles, userBubbleMaxWidth }: {
  message: ChatMessage; terminal: boolean; still: boolean; server: Server; markdownStyles: MarkdownStyleSets; userBubbleMaxWidth: number;
}) {
  const sorted = useMemo(() => sortFiles(shownOf(message.attachments), server), [message.attachments, server]);
  if (message.role === "user") {
    // A voice note's transcript is in the message once heard (C9); the words the owner typed come first.
    const status = deliveryLabel(message.delivery, message.queued);
    const time = when(message.createdAt);
    return (
      <UserMessageRow testID="message-user" still={Boolean(message.attachmentKey && cameIn.has(message.attachmentKey))} text={message.text} createdAt={message.createdAt} metaLabel={status ? `${status} · ${time}` : time}
        markdownStyles={markdownStyles.user} maxWidth={userBubbleMaxWidth}
        media={sorted.media.length ? <Media sorted={sorted} server={server} mine width={Math.min(COLLAGE_WIDTH, userBubbleMaxWidth)} /> : undefined}
        attachments={sorted.rest.length ? <Files sorted={sorted} mine /> : undefined} />
    );
  }
  return <ReplyRow message={message} terminal={terminal} still={still} server={server} markdownStyles={markdownStyles} sorted={sorted} />;
});

/**
 * Perry's reply: its words, with the photos, videos, sounds and documents it made among them where it put them (a run
 * of pictures as one collage), then what it attached. Every photo, video and sound in it is one list in the viewer, in
 * reading order.
 */
function ReplyRow({ message, terminal, still, server, markdownStyles, sorted }: {
  message: ChatMessage; terminal: boolean; still: boolean; server: Server; markdownStyles: MarkdownStyleSets; sorted: Sorted;
}) {
  const files = useContext(ChatFiles);
  const dark = useColorScheme() === "dark";
  const reply = useMemo(() => splitReply(message.text, files, server, dark), [message.text, files, server, dark]);
  const all = useMemo(() => {
    const list = [...(reply?.media ?? [])];
    for (const item of sorted.media) if (!list.some((had) => had.key === item.key)) list.push(item);
    return list;
  }, [reply, sorted]);
  const open = (item: MediaItem) => openMedia(all, Math.max(0, all.findIndex((had) => had.key === item.key)));
  return (
    <AssistantMessageRow testID={`message-${message.role}`} still={still} markdown={message.text} createdAt={message.createdAt} timeLabel={when(message.createdAt)}
      showMeta={terminal && !message.pending} markdownStyles={markdownStyles.assistant}
      body={reply ? <ReplyBody reply={reply} files={files} server={server} markdownStyles={markdownStyles} onOpen={open} /> : undefined}
      attachments={sorted.media.length || sorted.rest.length ? <><Media sorted={sorted} server={server} mine={false} width={COLLAGE_WIDTH} onOpen={open} /><Files sorted={sorted} mine={false} /></> : undefined} />
  );
}

function ReplyBody({ reply, files, server, markdownStyles, onOpen }: {
  reply: Reply; files: readonly ChatFile[]; server: Server; markdownStyles: MarkdownStyleSets; onOpen: (item: MediaItem) => void;
}) {
  // A link to one of Perry's files opens it: a photo, video or sound in the viewer, anything else in the phone's preview.
  const onLinkPress = (href: string) => {
    const item = reply.byHref.get(href) ?? resolveHref(href, files, server);
    if (!item) { void Linking.openURL(href).catch(() => undefined); return; }
    if (item.kind === "document") void openDocument(item, new AbortController().signal);
    else onOpen(item);
  };
  return (
    <View className="gap-2">
      {reply.parts.map((part, index) => {
        switch (part.type) {
          case "text": return <MobileEnrichedMarkdownText key={index} markdown={part.markdown} textStyle={markdownStyles.assistant.nativeTextStyle} onLinkPress={onLinkPress} />;
          case "media": return <Collage key={index} items={part.items} width={COLLAGE_WIDTH} onOpen={(item) => onOpen(item)} />;
          case "audio": return <AudioChip key={index} item={part.item} mine={false} />;
          case "doc": return <DocChip key={index} item={part.item} mine={false} />;
          case "visual": return <VisualPicture key={`${index}-${part.item?.key ?? "oversize"}`} title={part.title} item={part.item} onOpen={onOpen} />;
        }
      })}
    </View>
  );
}

/** A chart, table or calculator in a reply, as Perry's picture of it; a tap opens it full screen. */
function VisualPicture({ title, item, onOpen }: { title: string; item: MediaItem | null; onOpen: (item: MediaItem) => void }) {
  const [ratio, setRatio] = useState(1.2);
  const [failed, setFailed] = useState(false);
  if (!item) return <Text className="text-sm text-foreground-muted">{`Open this chat on your computer to see ${title}.`}</Text>;
  if (failed) return (
    <Pressable accessibilityRole="button" onPress={() => setFailed(false)}>
      <Text className="text-sm text-foreground-muted">{`Couldn’t load ${title}. Tap to retry.`}</Text>
    </Pressable>
  );
  return (
    <Pressable testID="visual" accessibilityRole="imagebutton" accessibilityLabel={`${title}. Opens full screen`} onPress={() => onOpen(item)} className="active:opacity-80">
      <Picture source={item.source} recyclingKey={item.key} contentFit="contain" className="w-full overflow-hidden rounded-[14px]" style={{ aspectRatio: ratio }}
        onLoad={({ source }) => { if (source.width > 0 && source.height > 0) setRatio(source.width / source.height); }} onError={() => setFailed(true)} />
    </Pressable>
  );
}

/** A message this phone is still sending, shown at once (outbox.ts). */
function OutgoingRow({ item, markdownStyles, userBubbleMaxWidth, onRetry, onDiscard }: {
  item: Outgoing; markdownStyles: MarkdownStyleSets; userBubbleMaxWidth: number; onRetry: (requestId: string) => void; onDiscard: (requestId: string) => void;
}) {
  // Waiting for a connection is not a failure: it goes by itself, and can be taken back meanwhile.
  const waiting = isWaiting(item);
  const connected = useConnection() === "connected";
  const { requestId } = item;
  const [still] = useState(() => cameIn.has(requestId));
  useEffect(() => {
    cameIn.add(requestId);
    if (cameIn.size > CAME_IN) cameIn.delete(cameIn.values().next().value!);
  }, [requestId]);
  const failed = item.stage === "failed" && !waiting;
  const sorted = useMemo(() => sortFiles(item.files.map((file) => ({ url: file.uri, fileName: file.name, contentType: file.mime, local: true, voice: file.voice })), NO_SERVER), [item.files]);
  return (
    <UserMessageRow testID="message-outgoing" still={still} text={item.text} createdAt={item.at} dimmed={failed}
      metaLabel={outgoingLabel(item, connected)} metaTone={failed ? "danger" : "default"}
      markdownStyles={markdownStyles.user} maxWidth={userBubbleMaxWidth}
      media={sorted.media.length ? <Media sorted={sorted} server={NO_SERVER} mine width={Math.min(COLLAGE_WIDTH, userBubbleMaxWidth)} /> : undefined}
      attachments={sorted.rest.length ? <Files sorted={sorted} mine /> : undefined}
      footer={failed || waiting ? (
        <View className="mt-1 flex-row gap-2">
          <Pill label="Remove" onPress={() => onDiscard(item.requestId)} />
          {failed ? <Pill label="Retry" primary onPress={() => onRetry(item.requestId)} /> : null}
        </View>
      ) : undefined} />
  );
}

function Pill({ label, primary, onPress }: { label: string; primary?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={4}
      className={primary ? "min-h-9 items-center justify-center rounded-full bg-primary px-3.5 active:opacity-70" : "min-h-9 items-center justify-center rounded-full bg-subtle px-3.5 active:opacity-70"}>
      <Text className={primary ? "font-t3-medium text-sm text-primary-foreground" : "font-t3-medium text-sm text-foreground"}>{label}</Text>
    </Pressable>
  );
}

/** Why a reply did not finish, in turnErrorCopy's words, and the engine's own, to copy. */
function TurnErrorRow({ error, errorCode }: { error?: string; errorCode?: string }) {
  const iconColor = useUniwindTheme()["--color-icon-subtle"]!;
  if (error === STOPPED) return <Text className="mb-4 px-1 font-t3-medium text-sm text-foreground-muted">Stopped</Text>;
  const copy = turnErrorCopy(errorCode);
  return (
    <View accessibilityRole="alert" testID="turn-error" className="mb-4 gap-1 rounded-2xl border border-warning-border bg-warning px-3.5 py-3">
      <View className="flex-row items-center gap-1.5">
        <SymbolView name="exclamationmark.triangle" size={13} tintColorClassName="accent-warning-foreground" type="monochrome" />
        <Text className="shrink font-t3-semibold text-sm text-warning-foreground">{copy.title}</Text>
      </View>
      <Text className="text-sm text-warning-foreground">{copy.guidance}</Text>
      {error ? (
        <View className="flex-row items-start gap-1">
          <Text selectable numberOfLines={6} className="flex-1 text-xs text-foreground-muted">{error}</Text>
          <CopyTextButton accessibilityLabel="Copy the error" text={error} tintColor={iconColor} buttonSize={28} iconSize={13} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The reply being written: T3's run fold counting "Working for 12s", the step it is on, then its words as they
 * stream (turnStreams.getChatStream, the dashboard's LiveReply), redrawn at most ten times a second. The words stay
 * until the chat holds them as a message, and go then: they are never gone in between, nor there twice.
 */
function LiveReply({ server, id, since, after, markdownStyles }: { server: Server; id: Id<"conversations">; since?: number; after?: string; markdownStyles: MarkdownStyleSets }) {
  const iconColor = useUniwindTheme()["--color-icon-subtle"]!;
  const rowSizing = useWorkRowSizing();
  const frame = useQuery(api.dashboard.getChat, { key: server.key, id })?.screenshot;
  const stream = useQuery(api.turnStreams.getChatStream, { key: server.key, id });
  const activity = useOptionalQuery(api.dashboard.getActivity, { key: server.key, id }).value;
  // The words last written, in which run, and the reply they come after. They go with that run, unless they go on in
  // the next (a message that joined it). An older Perry doesn't list its runs: there they are the stream's own.
  const [written, setWritten] = useState({ text: "", since, after });
  if (stream ? stream !== written.text || since !== written.since : written.text && since !== written.since) {
    setWritten({ text: stream ?? "", since, after: stream && written.text && stream.startsWith(written.text) ? written.after : after });
  }
  const shown = useThrottled(written, 100);
  const text = since === undefined ? (stream ? shown.text : "") : shown.after === after ? shown.text : "";
  const step = activity?.running ? activity.step?.label : undefined;
  const capped = (stream?.length ?? 0) >= STREAM_LIMIT;
  const [mounted] = useState(serverNow);
  return (
    <View testID="live-reply" accessibilityLiveRegion="polite" className="mb-5">
      <RunFoldRow>
        <WorkingFor since={since ?? mounted} rowSizing={rowSizing} />
      </RunFoldRow>
      {frame ? <LiveFrame frame={frame} server={server} /> : null}
      {step || !text ? <ThreadThinkingRow rowSizing={rowSizing} iconSubtleColor={iconColor} label={step ?? "Thinking"} testID="live-step" /> : null}
      {text ? (
        <View testID="live-text" className="px-1">
          <MobileEnrichedMarkdownText markdown={hasVisual(text) ? splitVisuals(text).map((piece) => piece.type === "text" ? piece.text : `*Drawing ${visualTitle(piece.spec)}…*`).join("\n\n") : text} textStyle={markdownStyles.assistant.nativeTextStyle} streaming />
        </View>
      ) : null}
      {capped ? <Text className="px-1 text-sm text-foreground-muted">This reply is too long to show as it is written. It appears in full when it is done.</Text> : null}
    </View>
  );
}

/** The screen Perry is looking at as it works: one frame, a tap opening it full screen. */
function LiveFrame({ frame, server }: { frame: Shown; server: Server }) {
  const sorted = useMemo(() => sortFiles([frame], server), [frame, server]);
  return <Media sorted={sorted} server={server} mine={false} width={COLLAGE_WIDTH} />;
}

/** "Working for 12s": its own second clock, so the reply's words aren't drawn again each second; still while covered. */
function WorkingFor({ since, rowSizing }: { since: number; rowSizing: ReturnType<typeof useWorkRowSizing> }) {
  const now = useVisibleSecondClock(true);
  return <RunFoldWorking label={`Working for ${took(Math.max(0, now - since))}`} rowSizing={rowSizing} />;
}
