import Constants from "expo-constants";
import { useState } from "react";
import { router } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { DashboardSignOut } from "~/dashboard/sign-out";
import { usePerry } from "~/perry/provider";
import { unencrypted, UNENCRYPTED_WARNING } from "~/perry/server";
import { PushSettings } from "~/push/cards";
import { ChatSettings } from "~/settings/chats";
import { NotificationSettings } from "~/settings/notifications";
import { PauseSettings } from "~/settings/pause";
import { space, TARGET, useColors } from "~/theme";
import { Button, Notice, Row, Screen, Text } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

const STATUS = { connecting: "Connecting", online: "Connected", restarting: "Restarting", offline: "Can't connect", unauthorized: "Not allowed", outdated: "Update needed" };

/** The server and the connection to it, the full dashboard, pausing Perry, this phone's notifications, and unpairing. */
export default function Settings() {
  const { session, connection, unpair } = usePerry();
  const [confirming, setConfirming] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const { url, urls, name } = session!.server;
  const colors = useColors();
  const onUnpair = () => {
    if (!confirming) setConfirming(true);
    // Only a server that has shown it is the paired one is asked to end the dashboard's sign-in (E10).
    else if (connection.status === "online" && session!.gate.calls) setLeaving(true);
    else void unpair();
  };
  return (
    <Screen>
      <View>
        <Row title="Status" detail={STATUS[connection.status]} />
        {name ? <Row title="Computer" detail={name} /> : null}
        <Row title="Address" detail={url} />
        {urls.length > 1 ? <Row title="Other addresses" detail={urls.filter((other) => other !== url).join("\n")} /> : null}
        {connection.status === "online" ? <Row title="Perry" detail={`${connection.version.perryVersion} ${connection.version.commit.slice(0, 7)}`.trim()} /> : null}
        <Row title="App" detail={Constants.expoConfig?.version ?? ""} />
        {/* The full dashboard, signed in as this phone, on a page of its own ((paired)/dashboard.tsx). */}
        <Pressable testID="settings-dashboard" accessibilityRole="button" accessibilityLabel="Dashboard" onPress={() => router.push("/dashboard")}
          style={({ pressed }) => [styles.link, { borderBottomColor: colors.border, opacity: pressed ? 0.6 : 1 }]}>
          <Text>Dashboard</Text>
          <Text variant="muted">›</Text>
        </Pressable>
      </View>
      {unencrypted(url) ? <Notice message={UNENCRYPTED_WARNING} /> : null}
      <PauseSettings />
      <ChatSettings />
      <PushSettings />
      <NotificationSettings />
      <View style={{ gap: space[2] }}>
        <Button variant="destructive" label={confirming ? "Tap again to unpair" : "Unpair this phone"} busy={leaving} onPress={onUnpair} />
        {confirming && !leaving ? <Button variant="secondary" label="Cancel" onPress={() => setConfirming(false)} /> : null}
        {leaving ? <DashboardSignOut server={url} onDone={unpair} /> : null}
        <Text variant="muted">Unpairing forgets the key on this phone. Remove the phone in Perry's Settings → Devices too.</Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  link: { minHeight: TARGET, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: space[3], borderBottomWidth: StyleSheet.hairlineWidth },
});
