// From T3 Code's apps/mobile/src/features/settings/SettingsRouteScreen.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: Perry's own rows in T3's grouped list (the computer, Pause and Update first, this phone's pages, what stays on
// the computer, About, Unpair); no search, sidebar or environment filter.
/**
 * Settings, opened from the gear on Chats: Perry's computer and whether it is reachable, Pause, updating it, this phone's
 * Notifications, Chats, Connection and Haptics, the app's own update, what is only on the computer, About, and Unpair. Each row
 * is a label and where it stands; the details are a page down.
 */
import Constants from "expo-constants";
import { useState } from "react";
import { Platform } from "react-native";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { useAsk } from "~/board/ask";
import { usePauseControl } from "~/board/pause";
import { usePerry } from "~/perry/provider";
import { addressKind } from "~/perry/server";
import { usePush } from "~/push/push";
import { useRetention } from "~/settings/chats";
import { connectionWord, pushWord, SettingsPage } from "~/settings/page";
import { ListActionRow } from "~/t3/components/ui/ListActionRow";
import { ListSection } from "~/t3/components/ui/ListSection";
import { ListToggleRow } from "~/t3/components/ui/ListToggleRow";
import { SettingsRow } from "~/t3/features/settings/components/SettingsRow";
import { usePerryUpdate } from "~/updates/perry";
import { AppUpdateSection } from "~/updates/rows";
import { haptic, setHaptics, useHaptics } from "~/ui/haptic";

export { ScreenError as ErrorBoundary } from "~/ui";

const days = (count: number) => `${count} ${count === 1 ? "day" : "days"}`;

export default function Settings() {
  const { session, connection, unpair } = usePerry();
  const { key, name, url, serverId } = session!.server;
  const { status } = usePush();
  const online = connection.status === "online";
  const view = useOptionalQuery(api.pause.status, { key }).value;
  const [pauseError, setPauseError] = useState("");
  const pause = usePauseControl({ serverKey: key, view, disabled: !online, onError: setPauseError });
  const retention = useRetention(key, serverId);
  const update = usePerryUpdate();
  const haptics = useHaptics();
  const [ask, sheet] = useAsk();
  const missed = !pause.isPaused ? view?.missed.length ?? 0 : 0;
  const app = Constants.expoConfig?.version ?? "";
  const about = [app && `App ${app}`, online && connection.version.perryVersion && `Perry ${connection.version.perryVersion}`].filter(Boolean).join(" · ");
  const settle = retention.known ? retention.known.autoSettleDays === null ? "Settle by hand" : `Settle after ${days(retention.known.autoSettleDays)}` : undefined;

  const confirmUnpair = () => ask({
    title: "Unpair this phone?",
    message: `This phone forgets ${name || "Perry"}, along with its chats, Board, to-dos and files kept here, and gets no more notifications from it.`,
    choice: { label: "Unpair", destructive: true },
    onChoose: () => { haptic.warning(); void unpair(); },
  });

  return (
    <SettingsPage testID="settings">
      <ListSection footer={[pauseError, update.footer].filter(Boolean).join(" ") || undefined}>
        <SettingsRow testID="settings-perry" icon="desktopcomputer" label={name || "Perry on your computer"} value={connectionWord(connection)} href="/settings/connection" />
        <ListActionRow testID="settings-pause" icon={pause.isPaused ? "play" : "pause"} label={pause.isPaused ? "Resume Perry" : "Pause Perry"}
          detail={view ? pause.isPaused ? "Paused" : "Running" : undefined}
          accessibilityLabel={view ? `${pause.isPaused ? "Resume Perry" : "Pause Perry"}, ${pause.isPaused ? "paused" : "running"}` : undefined} disabled={pause.off} loading={pause.busy} onPress={() => { setPauseError(""); pause.open(); }} />
        {missed ? (
          <SettingsRow testID="settings-missed" icon="calendar.badge.clock" label={`${missed === 1 ? "1 schedule" : `${missed} schedules`} missed a run`}
            value="Run now or Skip them on the Board" valuePosition="below" href="/board" />
        ) : null}
        {update.row}
      </ListSection>
      <ListSection title="This phone">
        {Platform.OS !== "web" ? <SettingsRow testID="settings-phone" icon="iphone" label="Phone access" href="/settings/phone" /> : null}
        <SettingsRow testID="settings-notifications" icon="bell.badge" label="Notifications" value={status.kind === "checking" && !online ? undefined : pushWord(status)} href="/settings/notifications" />
        {retention.live.missing ? null : <SettingsRow testID="settings-chats" icon="bubble.left.and.bubble.right" label="Chats" value={settle} href="/settings/chats" />}
        <SettingsRow testID="settings-connection" icon="wifi" label="Connection" value={addressKind(url)} href="/settings/connection" />
        {Platform.OS === "web" ? null : <ListToggleRow icon="iphone" label="Haptics" value={haptics} onValueChange={setHaptics} />}
      </ListSection>
      <AppUpdateSection />
      <ListSection>
        <SettingsRow testID="settings-knowledge" icon="person.crop.circle" label="What Perry knows about you" href="/settings/knowledge" />
        <SettingsRow testID="settings-computer" icon="laptopcomputer" label="On your computer" value="Brain, Riff, Projects, Apps…" valuePosition="below" href="/settings/computer" />
      </ListSection>
      <ListSection>
        <SettingsRow testID="settings-about" icon="info.circle" label="About" value={about} href="/settings/about" />
      </ListSection>
      <ListSection>
        <ListActionRow testID="settings-unpair" icon="iphone" tone="danger" label="Unpair this phone" onPress={confirmUnpair} />
      </ListSection>
      {pause.sheet}
      {sheet}
    </SettingsPage>
  );
}
