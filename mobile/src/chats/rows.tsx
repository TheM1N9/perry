/** The thread's rows: messages (yours and Perry's), ones still on their way, the reply being written, and what went wrong. */
import * as Clipboard from "expo-clipboard";
import { memo, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, View } from "react-native";
import { useOptionalQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ChatMessage } from "@/convex/dashboard";
import { turnErrorCopy } from "@/lib/turn-errors";
import { font, radius, size, space, useColors } from "~/theme";
import { Button, Text } from "~/ui";
import { deliveryLabel, outgoingLabel, useThrottled, when } from "./labels";
import type { Outgoing } from "./outbox";

/** The server's live text stops growing here (convex/lib/turn-stream.ts, STREAM_LIMIT). */
const STREAM_LIMIT = 100_000;
export const STOPPED = "Stopped before it finished.";

type Attachment = ChatMessage["attachments"][number];
export type Server = { url: string; key: string };

function Copyable({ text, children, label }: { text: string; children: React.ReactNode; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => { if (text) void Clipboard.setStringAsync(text).then(() => setCopied(true)); };
  return (
    <Pressable onLongPress={copy} delayLongPress={350} accessibilityLabel={label} accessibilityHint="Long press to copy"
      accessibilityActions={[{ name: "copy", label: "Copy" }]} onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === "copy") copy(); }}>
      {children}
      {copied ? <Text variant="muted" accessibilityLiveRegion="polite">Copied</Text> : null}
    </Pressable>
  );
}

function Attachments({ items, server, mine }: { items: Array<Attachment | { url: string; fileName: string; contentType: string; local: true; voice?: boolean }>; server: Server; mine: boolean }) {
  const colors = useColors();
  if (!items.length) return null;
  return (
    <View style={[styles.attachments, mine ? { justifyContent: "flex-end" } : null]}>
      {items.map((item, index) => {
        const removed = "removed" in item && item.removed;
        const voice = ("voice" in item && item.voice) || /^voice-note\.(m4a|ogg|webm)$/i.test(item.fileName);
        const uri = "local" in item ? item.url : item.url.startsWith("/") ? `${server.url}${item.url}` : item.url;
        if (!removed && !voice && item.contentType.startsWith("image/") && uri) {
          return <Image key={index} accessibilityLabel={item.fileName} accessibilityIgnoresInvertColors resizeMode="cover" style={styles.image}
            source={"local" in item ? { uri } : { uri, headers: { authorization: `Bearer ${server.key}` } }} />;
        }
        return (
          <View key={index} style={[styles.chip, { backgroundColor: colors.secondary }]}>
            <Text numberOfLines={1} style={{ fontSize: size.sm, color: removed ? colors.mutedForeground : colors.foreground }}>
              {voice ? "🎙 Voice note" : `📄 ${item.fileName}`}{removed ? " (deleted)" : ""}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** One message from the history, or one the server lists as on its way. */
export const MessageRow = memo(function MessageRow({ message, server, summary }: { message: ChatMessage; server: Server; summary?: string }) {
  const colors = useColors();
  const mine = message.role === "user";
  const status = mine ? deliveryLabel(message.delivery, message.queued) : null;
  // A voice note's transcript is in the message once heard (C9); the words the owner typed come first.
  return (
    <View style={[styles.message, mine ? styles.mine : null]} testID={`message-${message.role}`}>
      {!mine && summary ? <Text variant="muted" style={styles.summary}>{summary}</Text> : null}
      <Copyable text={message.text} label={`${mine ? "You" : "Perry"}: ${message.text}`}>
        {message.text ? (
          <View style={mine ? [styles.bubble, { backgroundColor: colors.secondary }] : null}>
            <Text selectable style={{ lineHeight: 22 }}>{message.text}</Text>
          </View>
        ) : null}
      </Copyable>
      <Attachments items={message.attachments} server={server} mine={mine} />
      <Text variant="muted" style={[styles.meta, mine ? { textAlign: "right" } : null]}>
        {[status, when(message.createdAt)].filter(Boolean).join(" · ")}
      </Text>
    </View>
  );
});

/** A message this phone is still sending, shown at once (outbox.ts). */
export function OutgoingRow({ item, server, onRetry, onDiscard }: { item: Outgoing; server: Server; onRetry: () => void; onDiscard: () => void }) {
  const colors = useColors();
  const failed = item.stage === "failed";
  return (
    <View style={[styles.message, styles.mine]} testID="message-outgoing">
      {item.text ? (
        <View style={[styles.bubble, { backgroundColor: colors.secondary, opacity: failed ? 0.6 : 1 }]}>
          <Text selectable style={{ lineHeight: 22 }}>{item.text}</Text>
        </View>
      ) : null}
      <Attachments server={server} mine items={item.files.map((file) => ({ url: file.uri, fileName: file.name, contentType: file.mime, local: true as const, voice: file.voice }))} />
      <Text variant={failed ? "error" : "muted"} style={[styles.meta, { textAlign: "right" }]} accessibilityLiveRegion="polite">
        {failed ? `Not sent${item.error ? `: ${item.error}` : ""}` : outgoingLabel(item)}
      </Text>
      {failed ? (
        <View style={styles.actions}>
          <Button variant="secondary" label="Remove" onPress={onDiscard} />
          <Button label="Retry" onPress={onRetry} />
        </View>
      ) : null}
    </View>
  );
}

/** Why a reply did not finish, in turnErrorCopy's words, and the engine's own. */
export function TurnErrorRow({ error, errorCode }: { error?: string; errorCode?: string }) {
  const colors = useColors();
  if (error === STOPPED) return <Text variant="muted" style={styles.message}>Stopped</Text>;
  const copy = turnErrorCopy(errorCode);
  return (
    <View accessibilityRole="alert" style={[styles.message, styles.error, { backgroundColor: colors.warningSoft }]} testID="turn-error">
      <Text style={{ ...font("semibold"), color: colors.warning }}>{copy.title}</Text>
      <Text style={{ color: colors.warning }}>{copy.guidance}</Text>
      {error ? <Text variant="muted" selectable numberOfLines={6}>{error}</Text> : null}
    </View>
  );
}

/**
 * The reply being written: the step it is on, then its words as they stream
 * (turnStreams.getChatStream, the dashboard's LiveReply), redrawn at most ten
 * times a second.
 */
export function LiveReply({ server, id }: { server: Server; id: Id<"conversations"> }) {
  const colors = useColors();
  const stream = useQuery(api.turnStreams.getChatStream, { key: server.key, id });
  const activity = useOptionalQuery(api.dashboard.getActivity, { key: server.key, id }).value;
  const text = useThrottled(stream ?? "", 100);
  const step = activity?.running ? activity.step?.label : undefined;
  const capped = (stream?.length ?? 0) >= STREAM_LIMIT;
  return (
    <View style={styles.message} testID="live-reply" accessibilityLiveRegion="polite">
      <View style={styles.step}>
        <ActivityIndicator size="small" color={colors.primary} />
        <Text variant="muted" testID="live-step">{step ?? (text ? "Writing" : "Thinking")}</Text>
      </View>
      {text ? <LiveText text={text} /> : null}
      {capped ? <Text variant="muted">This reply is too long to show as it is written. It appears in full when it is done.</Text> : null}
    </View>
  );
}

/** A block is cut at the first paragraph break this far past where it starts. */
const BLOCK = 2_000;

/**
 * Whole paragraphs, about BLOCK characters a block. A block's end depends only on the text before it, so
 * blocks already cut stay the same as the text grows: the memoized ones are not laid out again, only the last.
 */
function blocksOf(text: string): string[] {
  const blocks: string[] = [];
  for (let start = 0; start < text.length;) {
    const brk = text.indexOf("\n\n", start + BLOCK);
    const end = brk < 0 ? text.length : brk + 2;
    blocks.push(text.slice(start, end));
    start = end;
  }
  return blocks;
}

const Block = memo(function Block({ text }: { text: string }) {
  return <Text selectable style={{ lineHeight: 22 }}>{text.replace(/\n+$/, "")}</Text>;
});

/** The reply as it streams: a 100,000-character reply is ~50 blocks, and an update redraws one. */
function LiveText({ text }: { text: string }) {
  const blocks = useMemo(() => blocksOf(text), [text]);
  return <View testID="live-text" style={styles.blocks}>{blocks.map((block, index) => <Block key={index} text={block} />)}</View>;
}

const styles = StyleSheet.create({
  blocks: { gap: 22 },
  message: { paddingHorizontal: space[4], paddingVertical: space[2], gap: space[1] },
  mine: { alignItems: "flex-end" },
  bubble: { maxWidth: "85%", borderRadius: radius.xl, paddingHorizontal: space[3], paddingVertical: space[2] },
  meta: { fontSize: size.xs },
  summary: { fontSize: size.xs },
  attachments: { flexDirection: "row", flexWrap: "wrap", gap: space[2], maxWidth: "85%" },
  image: { width: 180, height: 180, borderRadius: radius.lg },
  chip: { paddingHorizontal: space[3], paddingVertical: space[2], borderRadius: radius.lg, maxWidth: 260 },
  actions: { flexDirection: "row", gap: space[2] },
  error: { marginHorizontal: space[4], borderRadius: radius.lg, padding: space[3] },
  step: { flexDirection: "row", alignItems: "center", gap: space[2] },
});
