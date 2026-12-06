/**
 * Settings → Connection: Perry on the computer and whether it answers, the address in use and how it is reached, the
 * others it has, the warning for one that is not encrypted, and what to do while it doesn't answer, as the banner over
 * the tabs offers it (src/ui/index.tsx): Try again, Check again for an update, or Pair again with another Perry.
 */
import { View } from "react-native";
import { usePerry } from "~/perry/provider";
import { addressKind, unencrypted, UNENCRYPTED_WARNING } from "~/perry/server";
import { connectionWord, SettingsPage } from "~/settings/page";
import { ListActionRow } from "~/t3/components/ui/ListActionRow";
import { ListRowLayout } from "~/t3/components/ui/ListRowLayout";
import { ListSection } from "~/t3/components/ui/ListSection";
import { Notice, useTryAgain } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function Connection() {
  const { session, connection, unpair } = usePerry();
  const [trying, retry] = useTryAgain();
  const { url, urls, name } = session!.server;
  const others = urls.filter((other) => other !== url);
  const why = connection.status === "offline" || connection.status === "unauthorized" || connection.status === "outdated" ? connection.reason
    : connection.status === "restarting" ? "Perry is restarting. It reconnects on its own." : undefined;
  return (
    <SettingsPage testID="settings-connection-page">
      <ListSection footer={why}>
        <ListRowLayout icon="desktopcomputer" label={name ? `Perry on ${name}` : "Perry on your computer"} detail={connectionWord(connection)} />
        {connection.status === "unauthorized" ? <ListActionRow icon="qrcode.viewfinder" label="Pair again" onPress={() => void unpair()} />
          : connection.status === "outdated" ? <ListActionRow icon="arrow.clockwise" label={trying ? "Checking…" : "Check again"} loading={trying} onPress={retry} />
          : connection.status === "online" || (connection.status === "offline" && connection.cause === "phone") ? null
          : <ListActionRow icon="arrow.clockwise" label={trying ? "Trying…" : "Try again"} loading={trying} onPress={retry} />}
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
