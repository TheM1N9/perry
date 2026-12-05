/**
 * Settings → Connection: Perry on the computer and whether it answers, the address in use and how it is reached, the
 * others it has, the warning for one that is not encrypted, and Try again.
 */
import { View } from "react-native";
import { usePerry } from "~/perry/provider";
import { addressKind, unencrypted, UNENCRYPTED_WARNING } from "~/perry/server";
import { connectionWord, SettingsPage } from "~/settings/page";
import { ListActionRow } from "~/t3/components/ui/ListActionRow";
import { ListRowLayout } from "~/t3/components/ui/ListRowLayout";
import { ListSection } from "~/t3/components/ui/ListSection";
import { Notice } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function Connection() {
  const { session, connection, retry } = usePerry();
  const { url, urls, name } = session!.server;
  const others = urls.filter((other) => other !== url);
  const why = connection.status === "offline" || connection.status === "unauthorized" || connection.status === "outdated" ? connection.reason
    : connection.status === "restarting" ? "Perry is restarting. It reconnects on its own." : undefined;
  return (
    <SettingsPage testID="settings-connection-page">
      <ListSection footer={why}>
        <ListRowLayout icon="desktopcomputer" label={name ? `Perry on ${name}` : "Perry on your computer"} detail={connectionWord(connection)} />
        {connection.status === "online" ? null : <ListActionRow icon="arrow.clockwise" label="Try again" onPress={retry} />}
      </ListSection>
      <ListSection>
        <View accessible><ListRowLayout label="Address" description={url} /></View>
        <ListRowLayout label="Connected over" detail={addressKind(url)} />
        {others.length ? <View accessible><ListRowLayout label="Other addresses" description={others.join("\n")} /></View> : null}
      </ListSection>
      {unencrypted(url) ? <Notice message={UNENCRYPTED_WARNING} /> : null}
    </SettingsPage>
  );
}
