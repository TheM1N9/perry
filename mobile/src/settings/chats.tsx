/**
 * Settings → Chats on the phone: the same two numbers as the dashboard's Settings → Chats (convex/settle.ts), after
 * T3 Code's AutoSettleDaysField: settle idle chats after so many days, delete settled chats after so many more.
 * Each change saves at once; a Perry from before settling shows nothing here.
 */
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Switch, View } from "react-native";
import { useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { errorText } from "@/lib/format";
import { DELETE_RANGE, SETTLE_RANGE } from "@/lib/settled";
import { retentionName, useLiveMaybe, type Retention } from "~/chats/settle";
import { usePerry } from "~/perry/provider";
import { font, radius, size, space, TARGET, useColors } from "~/theme";
import { Notice, Text } from "~/ui";

export function ChatSettings() {
  const { session, connection } = usePerry();
  const { key } = session!.server;
  const live = useLiveMaybe<Retention>(retentionName, { key });
  const save = useMutation(api.settle.setRetention);
  // What was just chosen, shown until Perry's own copy says the same.
  const [chosen, setChosen] = useState<Partial<Retention>>({});
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setChosen({}), [live.value?.autoSettleDays, live.value?.deleteSettledDays]);
  if (live.missing) return null;
  const value = live.value ? { ...live.value, ...chosen } : undefined;
  const offline = connection.status !== "online";
  const change = (next: Partial<Pick<Retention, "autoSettleDays" | "deleteSettledDays">>) => {
    setChosen((current) => ({ ...current, ...next }));
    setProblem(null);
    save({ key, ...next }).catch((cause: unknown) => { setChosen({}); setProblem(`Couldn't save it: ${errorText(cause)}`); });
  };
  const cleanup = value?.lastCleanup;
  return (
    <View style={{ gap: space[3] }} testID="chat-settings">
      <Text variant="heading">Chats</Text>
      <Text variant="muted">Swipe a chat left to settle it when you're done; any new message brings it back.</Text>
      <Days label="Settle idle chats" detail="days without a new message" range={SETTLE_RANGE} value={value?.autoSettleDays} disabled={!value || offline} onChange={(autoSettleDays) => change({ autoSettleDays })} />
      <Days label="Delete settled chats" detail="days after settling" range={DELETE_RANGE} value={value?.deleteSettledDays} disabled={!value || offline} onChange={(deleteSettledDays) => change({ deleteSettledDays })} />
      {value?.deleteSettledDays ? <Text variant="muted">A deleted chat, its messages and the files only it had can't be brought back. Pinned chats, chats still in progress, and the chats of schedules, tasks and agents are never deleted.</Text> : null}
      {cleanup ? <Text variant="muted" testID="last-cleanup">Last clean-up, {new Date(cleanup.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}: deleted {cleanup.chats} settled {cleanup.chats === 1 ? "chat" : "chats"} and freed {(cleanup.bytes / 1024 / 1024).toFixed(1)} MB.</Text> : null}
      {live.error ? <Notice message={errorText(live.error)} /> : null}
      {problem ? <Notice message={problem} /> : null}
    </View>
  );
}

/** A switch, and while it is on, − days + (T3's NumberField, min to max). */
function Days({ label, detail, range, value, disabled, onChange }: {
  label: string; detail: string; range: { min: number; max: number; start: number }; value: number | null | undefined; disabled: boolean; onChange: (days: number | null) => void;
}) {
  const colors = useColors();
  const on = value !== null && value !== undefined;
  const step = (by: number) => { if (on) onChange(Math.min(range.max, Math.max(range.min, value + by))); };
  return (
    <View style={{ gap: space[2] }}>
      <View style={styles.row}>
        <Text style={{ flex: 1 }}>{label}</Text>
        <Switch accessibilityLabel={label} value={on} disabled={disabled} onValueChange={(next) => onChange(next ? range.start : null)} trackColor={{ true: colors.primary }} />
      </View>
      {on ? (
        <View style={styles.row} accessibilityRole="adjustable" accessibilityLabel={`${label}: after ${value} ${value === 1 ? "day" : "days"}`}
          accessibilityValue={{ min: range.min, max: range.max, now: value }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(event) => step(event.nativeEvent.actionName === "increment" ? 1 : -1)}>
          <Text variant="muted">After</Text>
          <Stepper label="One day fewer" text="−" disabled={disabled || value <= range.min} onPress={() => step(-1)} />
          <Text style={[font("semibold"), styles.days]} testID={`${label}-days`}>{value}</Text>
          <Stepper label="One day more" text="+" disabled={disabled || value >= range.max} onPress={() => step(1)} />
          <Text variant="muted" style={{ flex: 1 }}>{detail}</Text>
        </View>
      ) : null}
    </View>
  );
}

function Stepper({ label, text, disabled, onPress }: { label: string; text: string; disabled: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.stepper, { backgroundColor: colors.secondary, opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}>
      <Text style={[font("semibold"), { fontSize: size.lg }]}>{text}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space[2], minHeight: TARGET },
  stepper: { minHeight: TARGET, minWidth: TARGET, alignItems: "center", justifyContent: "center", borderRadius: radius.lg },
  days: { minWidth: 36, textAlign: "center", fontVariant: ["tabular-nums"] },
});
