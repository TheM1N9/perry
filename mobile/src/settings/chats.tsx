/**
 * Settings → Chats on the phone: the same two numbers as the dashboard's Settings → Chats (convex/settle.ts), after
 * T3 Code's AutoSettleDaysField: settle idle chats after so many days, delete settled chats after so many more.
 * Each change saves at once; a Perry from before settling shows nothing here. Offline, the values last seen this launch
 * show, read only; never seen, the page says when they show rather than drawing switches that are off.
 */
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { errorText } from "@/lib/format";
import { DELETE_RANGE, SETTLE_RANGE } from "@/lib/settled";
import { retentionName, useLiveMaybe, type Retention } from "~/chats/settle";
import { usePerry } from "~/perry/provider";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { ListSection } from "~/t3/components/ui/ListSection";
import { ListToggleRow } from "~/t3/components/ui/ListToggleRow";

/** The last values Perry gave, for its server: one, replaced by the next, and forgotten on unpairing. */
let kept: { serverId: string; value: Retention } | null = null;

export function forgetKeptRetention() {
  kept = null;
}

/** Perry's settling days as they are now (`live`), or else as last seen this launch (`known`). */
export function useRetention(key: string, serverId: string) {
  const live = useLiveMaybe<Retention>(retentionName, { key });
  useEffect(() => { if (live.value) kept = { serverId, value: live.value }; }, [live.value, serverId]);
  return { live, known: live.value ?? (kept?.serverId === serverId ? kept.value : undefined) };
}

/** Under switches kept from before while Perry can't be reached. */
export const BACK = "Can be changed when Perry is back.";

export function ChatSettings() {
  const { session, connection } = usePerry();
  const { key, serverId } = session!.server;
  const { live, known } = useRetention(key, serverId);
  const save = useMutation(api.settle.setRetention);
  // What was just chosen, shown until Perry's own copy says the same.
  const [chosen, setChosen] = useState<Partial<Retention>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setChosen({}), [live.value?.autoSettleDays, live.value?.deleteSettledDays]);
  if (live.missing) return <Text textRole="footnote" className="px-4 text-foreground-muted">Update Perry on your computer to settle chats from here.</Text>;
  const offline = connection.status !== "online";
  if (!known) {
    return <Text textRole="footnote" accessibilityLiveRegion="polite" className="px-4 text-foreground-muted">
      {live.error ? errorText(live.error) : offline ? "Shown once Perry is connected." : "Checking…"}
    </Text>;
  }
  const value = { ...known, ...chosen };
  const change = (next: Partial<Pick<Retention, "autoSettleDays" | "deleteSettledDays">>) => {
    setChosen((current) => ({ ...current, ...next }));
    setProblem(null);
    save({ key, ...next }).catch((cause: unknown) => { setChosen({}); setProblem(`Couldn't save it: ${errorText(cause)}`); });
  };
  const cleanup = value.lastCleanup;
  const trouble = problem ?? (live.error ? errorText(live.error) : null);
  return (
    <View className="gap-6" testID="chat-settings">
      <Days label="Settle idle chats" detail="days without a new message" range={SETTLE_RANGE} value={value.autoSettleDays} disabled={offline || !live.value}
        footer={trouble ?? (offline ? BACK : undefined)} onChange={(autoSettleDays) => change({ autoSettleDays })} />
      <Days label="Delete settled chats" detail="days after settling" range={DELETE_RANGE} value={value.deleteSettledDays} disabled={offline || !live.value}
        footer={[
          value.deleteSettledDays ? "A deleted chat, its messages and the files only it had can't be brought back. Pinned chats, chats still in progress, and the chats of schedules, tasks and agents are never deleted." : "",
          cleanup ? `Last clean-up, ${new Date(cleanup.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}: deleted ${cleanup.chats} settled ${cleanup.chats === 1 ? "chat" : "chats"} and freed ${(cleanup.bytes / 1024 / 1024).toFixed(1)} MB.` : "",
        ].filter(Boolean).join("\n\n") || undefined}
        onChange={(deleteSettledDays) => change({ deleteSettledDays })} />
    </View>
  );
}

/** A switch, and while it is on, − days + (T3's NumberField, min to max), in one group. */
function Days({ label, detail, range, value, disabled, footer, onChange }: {
  label: string; detail: string; range: { min: number; max: number; start: number }; value: number | null | undefined; disabled: boolean; footer?: string; onChange: (days: number | null) => void;
}) {
  const on = value !== null && value !== undefined;
  const step = (by: number) => { if (on) onChange(Math.min(range.max, Math.max(range.min, value + by))); };
  return (
    <ListSection footer={footer}>
      <ListToggleRow label={label} value={on} disabled={disabled} onValueChange={(next) => onChange(next ? range.start : null)} />
      {on ? (
        <View className="min-h-14 flex-row items-center gap-2 px-4 py-2" accessible accessibilityRole="adjustable" accessibilityLabel={`${label}: after ${value} ${value === 1 ? "day" : "days"}`}
          accessibilityValue={{ min: range.min, max: range.max, now: value }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(event) => step(event.nativeEvent.actionName === "increment" ? 1 : -1)}>
          <Text className="text-foreground-muted">After</Text>
          <Stepper label="One day fewer" text="−" disabled={disabled || value <= range.min} onPress={() => step(-1)} />
          <Text testID={`${label}-days`} className="min-w-9 text-center font-t3-bold text-base text-foreground" style={{ fontVariant: ["tabular-nums"] }}>{value}</Text>
          <Stepper label="One day more" text="+" disabled={disabled || value >= range.max} onPress={() => step(1)} />
          <Text className="flex-1 text-foreground-muted">{detail}</Text>
        </View>
      ) : null}
    </ListSection>
  );
}

function Stepper({ label, text, disabled, onPress }: { label: string; text: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} hitSlop={4}
      className={`min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-card active:opacity-60 ${disabled ? "opacity-40" : ""}`}>
      <Text className="font-t3-bold text-lg text-foreground">{text}</Text>
    </Pressable>
  );
}
