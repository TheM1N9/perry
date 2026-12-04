/**
 * Where a chat in the list stands, as the dashboard shows it: an icon and a short word, readable without
 * hovering, never a bare coloured dot. Working (a spinner and how long), Needs you (amber), Failed (red),
 * Done (a green check until the chat is opened); an idle chat that has been read shows nothing.
 */
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { font, size, space, useColors } from "~/theme";
import { Text } from "~/ui";
import type { CachedChat } from "./cache";
import type { ChatListItem } from "./contract";

export type ChatState =
  | { kind: "working"; since: number }
  | { kind: "needs-you" }
  | { kind: "failed"; word: "Failed" | "Not sent" }
  | { kind: "done" };

export function chatState(chat: ChatListItem | CachedChat, unsent: boolean): ChatState | null {
  if (unsent) return { kind: "failed", word: "Not sent" };
  if (!("status" in chat)) return chat.unseen ? { kind: "done" } : null;
  switch (chat.status) {
    case "needs-approval": return { kind: "needs-you" };
    // An agent knows when it started; a chat's reply started with the message that asked for it.
    case "running": return { kind: "working", since: chat.agent?.startedAt ?? chat.lastMessageAt };
    case "error": return { kind: "failed", word: "Failed" };
    case "idle": return chat.unseen ? { kind: "done" } : null;
  }
}

/** "now", "4m", "2h", "3d". */
export function elapsed(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** The words a screen reader says for it. */
export function stateWords(state: ChatState | null, now: number): string | null {
  if (!state) return null;
  switch (state.kind) {
    case "working": { const time = elapsed(now - state.since); return time === "now" ? "Working" : `Working for ${time.replace(/m$/, " minutes").replace(/h$/, " hours").replace(/d$/, " days")}`; }
    case "needs-you": return "Needs you";
    case "failed": return state.word;
    case "done": return "Done, new reply";
  }
}

/** Now, again every 30 seconds while `ticking` (a chat is working); the timer goes with the screen. */
export function useClock(ticking: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

export function ChatStateLabel({ state, now }: { state: ChatState; now: number }) {
  const colors = useColors();
  const tone = state.kind === "working" ? colors.primary : state.kind === "needs-you" ? colors.warning : state.kind === "failed" ? colors.destructive : colors.success;
  const word = state.kind === "working" ? `Working${elapsed(now - state.since) === "now" ? "" : ` · ${elapsed(now - state.since)}`}`
    : state.kind === "needs-you" ? "Needs you" : state.kind === "failed" ? state.word : "Done";
  // The row's own label says it in words; this is what is seen.
  return (
    <View style={styles.label} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden testID={`chat-state-${state.kind}`}>
      {state.kind === "working" ? <ActivityIndicator size="small" color={tone} style={styles.spinner} />
        : <Text style={[styles.icon, { color: tone }]}>{state.kind === "needs-you" ? "⚠︎" : state.kind === "failed" ? "✕" : "✓"}</Text>}
      <Text style={{ ...font("medium"), fontSize: size.sm, color: tone }}>{word}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  label: { flexDirection: "row", alignItems: "center", gap: space[1] },
  spinner: { transform: [{ scale: 0.8 }] },
  icon: { ...font("semibold"), fontSize: size.sm },
});
