/**
 * What this phone is told about (the `notify` settings Perry keeps for the
 * device), each a switch. `push:setPrefs` changes the ones named and answers
 * with all of them, so naming none reads them. Whether previews show is with
 * the push status above (push/cards.tsx).
 */
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { StyleSheet, Switch, View } from "react-native";
import { BackendError } from "@/client/backend";
import { useConvex } from "@/client/react";
import { errorText } from "@/lib/format";
import { usePerry } from "~/perry/provider";
import { usePush } from "~/push/push";
import { space, TARGET, useColors } from "~/theme";
import { Notice, Text } from "~/ui";

const SETTINGS = [
  { name: "approvals", label: "Approvals", detail: "Perry is waiting for you to allow something.", initial: true },
  { name: "questions", label: "Questions", detail: "Perry asked you something.", initial: true },
  { name: "replies", label: "Finished replies", detail: "A long reply finished in a chat you weren't looking at.", initial: true },
  { name: "todos", label: "To-do reminders", detail: "A to-do is due.", initial: true },
  { name: "meetings", label: "Meeting notes", detail: "Notes from a meeting are ready.", initial: true },
  { name: "alsoChannels", label: "Telegram and WhatsApp too", detail: "Also send there, instead of to this phone alone.", initial: false },
] as const;

type Name = (typeof SETTINGS)[number]["name"];
type Prefs = Partial<Record<Name, boolean>>;

/** Why this phone has no notification settings, as the owner should hear it. */
function reason(error: unknown): string {
  if (error instanceof BackendError && error.status === 404) return "Update Perry on your computer to choose notifications here.";
  if (error instanceof BackendError && /paired phone/i.test(error.message)) return "Pair this phone with a code from Settings → Devices on your computer to choose its notifications.";
  return errorText(error);
}

export function NotificationSettings() {
  const { session, connection } = usePerry();
  const client = useConvex();
  const push = usePush();
  const { key } = session!.server;
  const colors = useColors();
  const online = connection.status === "online";
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [saving, setSaving] = useState<Name | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Moves when a save starts and when it ends: a read that overlapped one may hold what was there before. */
  const saves = useRef(0);

  const send = useCallback(async (notify: Prefs) => {
    const { value } = await client.call<{ notify: Prefs }>("push:setPrefs", { key, notify }, { timeoutMs: 15_000 });
    return value.notify;
  }, [client, key]);

  // Read each time the tab is opened, and again each time Perry is back (`connection` is reported anew then,
  // also after the background, when it still read online while nothing could be sent).
  useFocusEffect(useCallback(() => {
    if (connection.status !== "online") return;
    let current = true;
    const before = saves.current;
    const fresh = () => current && saves.current === before;
    send({}).then(
      (all) => { if (fresh()) { setPrefs(all); setProblem(null); } },
      (error: unknown) => { if (fresh()) setProblem(reason(error)); },
    );
    return () => { current = false; };
  }, [connection, send]));

  const change = (name: Name, value: boolean) => {
    setPrefs((before) => ({ ...before, [name]: value }));
    setSaving(name);
    setProblem(null);
    saves.current += 1;
    send({ [name]: value })
      .then(setPrefs, (error: unknown) => {
        setPrefs((before) => ({ ...before, [name]: !value }));
        setProblem(`Couldn't save that: ${reason(error)}`);
      })
      .finally(() => { saves.current += 1; setSaving(null); });
  };

  // The push status above already says why this Perry or this key gets no push.
  if (push.status.kind === "server") return null;

  return (
    <View style={{ gap: space[2] }}>
      <Text variant="heading">Notify this phone</Text>
      {problem ? <Notice message={problem} /> : null}
      {prefs ? SETTINGS.map((setting) => (
        <View key={setting.name} style={[styles.row, { borderBottomColor: colors.border }]}>
          <View style={styles.label} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Text>{setting.label}</Text>
            <Text variant="muted">{setting.detail}</Text>
          </View>
          <Switch accessibilityLabel={setting.label} accessibilityHint={setting.detail} trackColor={{ true: colors.primary }}
            value={prefs[setting.name] ?? setting.initial} disabled={!online || saving !== null} onValueChange={(value) => change(setting.name, value)} />
        </View>
      )) : problem ? null : <Text variant="muted">{online ? "Checking…" : "Shown once Perry is connected."}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: TARGET, flexDirection: "row", alignItems: "center", gap: space[3], paddingVertical: space[2], borderBottomWidth: StyleSheet.hairlineWidth },
  label: { flex: 1, gap: space[1] },
});
