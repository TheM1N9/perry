/** What the app says about notifications: on Needs you, and in Settings. */
import { useState } from "react";
import { Linking, StyleSheet, Switch, View } from "react-native";
import { space, TARGET, useColors } from "~/theme";
import { Button, Notice, Row, Text } from "~/ui";
import { usePush } from "./push";

const DENIED = "Notifications are off for Perry. Turn them on in this phone's settings to hear when Perry needs you.";
const openSettings = () => { void Linking.openSettings(); };

/** On Needs you: the offer to turn push on, or that it was refused (E40). */
export function PushCard() {
  const { status, turnOn } = usePush();
  const [asking, setAsking] = useState(false);
  if (status.kind === "denied") {
    return <Notice message={DENIED}><Button variant="secondary" label="Open phone settings" onPress={openSettings} /></Notice>;
  }
  if (status.kind !== "ask") return null;
  return (
    <Notice tone="quiet" message="Get a notification when Perry needs your approval or an answer.">
      <Button label="Turn on notifications" busy={asking} onPress={() => { setAsking(true); void turnOn().finally(() => setAsking(false)); }} />
    </Notice>
  );
}

const STATE = { checking: "Checking…", ask: "Not turned on", denied: "Off in this phone's settings", on: "On", unavailable: "Off", server: "Off", error: "Not set up yet" };

/** In Settings: whether this phone gets push, and why not (E43). */
export function PushSettings() {
  const { status, turnOn, setPreviews } = usePush();
  const colors = useColors();
  return (
    <View style={styles.block}>
      <Row title="Notifications" detail={STATE[status.kind]} />
      {status.kind === "unavailable" || status.kind === "server" ? <Text variant="muted">{status.reason} Needs you still works.</Text> : null}
      {status.kind === "error" ? <Text variant="muted">{status.reason} The app tries again when it reconnects.</Text> : null}
      {status.kind === "ask" ? <Button variant="secondary" label="Turn on notifications" onPress={() => void turnOn()} /> : null}
      {status.kind === "denied" ? <Button variant="secondary" label="Open phone settings" onPress={openSettings} /> : null}
      {status.kind === "on" && status.previews !== undefined ? (
        <View style={styles.row}>
          <Text style={styles.label}>Show previews in notifications</Text>
          <Switch accessibilityLabel="Show previews in notifications" value={status.previews} onValueChange={(value) => void setPreviews(value)} trackColor={{ true: colors.primary }} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: space[2] },
  row: { minHeight: TARGET, flexDirection: "row", alignItems: "center", gap: space[3] },
  label: { flex: 1 },
});
