/**
 * An agent the chat started, as T3 Code shows a subagent: its engine's mark in a round avatar with a dot for its state,
 * its title, its state in a word, how long it has run, and a chevron (none for a worker, which has nothing to open). The dashboard's row (components/dashboard/chat/
 * agents.tsx) in the phone's kit. A tap opens the agent's own chat, or its task on the Board when it has none.
 */
import { memo, useEffect } from "react";
import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import Animated, { cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import type { ChatAgent } from "@/convex/dashboard";
import { ENGINE_LABELS } from "@/convex/lib/engines";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { useVisibleSecondClock } from "~/t3/features/threads/use-visible-second-clock";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { haptic } from "~/ui/haptic";
import { EngineIcon } from "./engine-icon";
import { took } from "./work";

type Tone = "running" | "needs-you" | "failed" | "done" | "stopped";

/** Each state's word, as the dashboard says it. "lost": a worker that ended without saying how (shown as failed). */
const WORDS: Record<string, string> = { queued: "Queued", running: "Running", blocked: "Needs you", done: "Completed", failed: "Failed", cancelled: "Stopped", lost: "Lost" };

/** The dot's colour; the word beside it says the same, so colour is never alone. */
const DOT: Record<Tone, string> = { running: "bg-sky-500", "needs-you": "bg-amber-500", failed: "bg-red-500", done: "bg-emerald-500/70", stopped: "bg-zinc-400" };

const isActive = (agent: ChatAgent) => agent.execution?.active ?? (agent.status === "running" || agent.status === "queued");

function toneOf(status: string, active: boolean): Tone {
  return active ? "running" : status === "blocked" ? "needs-you" : status === "failed" || status === "lost" ? "failed" : status === "done" ? "done"
    : status === "cancelled" ? "stopped" : "running";
}

/** "50 seconds", "1 minute 5 seconds", for a screen reader. */
function spoken(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const unit = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  if (seconds < 60) return unit(seconds, "second");
  return `${unit(Math.floor(seconds / 60), "minute")}${seconds % 60 ? ` ${unit(seconds % 60, "second")}` : ""}`;
}

/** The running dot breathes, gently; still where Reduce Motion is on, and stopped once the agent is. */
function Dot({ tone, ring }: { tone: Tone; ring: string }) {
  const reduced = useReducedMotion();
  const opacity = useSharedValue(1);
  const pulsing = tone === "running" && !reduced;
  useEffect(() => {
    if (!pulsing) { opacity.value = 1; return; }
    opacity.value = withRepeat(withTiming(0.45, { duration: 1000 }), -1, true);
    return () => cancelAnimation(opacity);
  }, [pulsing, opacity]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View className={`absolute -right-0.5 -bottom-0.5 size-3 rounded-full ${DOT[tone]}`} style={[{ borderWidth: 2, borderColor: ring }, style]} />;
}

export const AgentRow = memo(function AgentRow({ agent }: { agent: ChatAgent }) {
  const router = useRouter();
  const theme = useUniwindTheme();
  const active = isActive(agent);
  const label = agent.execution?.label ?? WORDS[agent.status] ?? agent.status;
  const word = label === "Working" ? "Running" : label;
  const tone = toneOf(agent.status, active);
  const finishedAt = agent.execution ? agent.execution.finishedAt : agent.finishedAt;
  const timeless = Boolean(agent.execution && !active && finishedAt === undefined);
  // One shared second for every row on screen, and none while the chat is covered or the app is away.
  const now = useVisibleSecondClock(active && !timeless);
  const elapsed = Math.max(0, (finishedAt ?? now) - agent.startedAt);
  const engine = agent.engine ? ENGINE_LABELS[agent.engine] : undefined;
  const open = () => {
    haptic.light();
    if (agent.conversationId) router.push({ pathname: "/chat/[id]", params: { id: agent.conversationId } });
    else router.push({ pathname: "/work/[id]", params: { id: `task:${agent.id}` } });
  };
  const said = `${agent.title}, ${word.toLocaleLowerCase()}${timeless ? "" : `, ${spoken(elapsed)}`}`;
  const content = <>
    <View className="size-9 items-center justify-center rounded-full border border-border bg-subtle">
      <EngineIcon engine={agent.engine} size={18} />
      <Dot tone={tone} ring={theme["--color-screen"] ?? "#000"} />
    </View>
    <View className="min-w-0 flex-1">
      <Text numberOfLines={1} className="font-t3-medium text-sm text-foreground">{agent.title}</Text>
      <Text numberOfLines={1} className="text-xs text-foreground-muted">{word}</Text>
    </View>
    {timeless ? null : <Text className="text-xs tabular-nums text-foreground-muted">{took(elapsed)}</Text>}
  </>;
  // A worker has no chat of its own: nothing to open, and its report comes into this chat.
  if (agent.kind === "worker") return <View testID="chat-agent" accessible accessibilityLabel={`Worker: ${said}`} className="min-h-14 flex-row items-center gap-3 rounded-xl px-1 py-2">{content}</View>;
  return (
    <Pressable testID="chat-agent" accessibilityRole="button" onPress={open} accessibilityLabel={`Open ${engine ? `${engine} ` : ""}agent: ${said}`}
      className="min-h-14 flex-row items-center gap-3 rounded-xl px-1 py-2 active:bg-subtle">
      {content}
      <SymbolView name="chevron.right" size={12} weight="semibold" tintColor={theme["--color-icon-subtle"]} type="monochrome" />
    </Pressable>
  );
});
