/** Settings → Perry app: the app's own update, as one row that does what it says, and whether it updates by itself. */
import { useFocusEffect } from "expo-router";
import { useEffect } from "react";
import { usePerry } from "~/perry/provider";
import { ListActionRow } from "~/t3/components/ui/ListActionRow";
import { ListSection } from "~/t3/components/ui/ListSection";
import { ListToggleRow } from "~/t3/components/ui/ListToggleRow";
import { check, install, restartWhenSent, setAutoUpdate, updateRowInFront, UPDATES, updatesReached, useAppUpdate, useAutoUpdate, type AppUpdate } from "./app-update";

function words(update: AppUpdate): { label: string; detail?: string; busy?: boolean; footer?: string } {
  switch (update.kind) {
    case "idle": return { label: "Check for updates" };
    case "checking": return { label: "Check for updates", busy: true };
    case "current": return { label: "Check for updates", detail: "Up to date" };
    case "available": return { label: "Update", detail: "New version" };
    case "ready": return { label: "Update", detail: "Ready" };
    case "downloading": return { label: "Update", detail: `${Math.round(update.progress * 100)}%`, busy: true };
    case "waiting": return { label: "Update", detail: "After your message", busy: true };
    case "restarting": return { label: "Update", busy: true };
    case "build": return { label: "Check for updates", detail: "Needs a new install" };
    case "back": return { label: "Check for updates", detail: "Went back", footer: "The last update didn't work, so the app went back to the one before." };
    case "failed": return { label: "Check for updates", detail: "Didn't work", footer: update.why };
  }
}

export const AppUpdateSection = () => UPDATES ? <Section /> : null;

function Section() {
  const { connection } = usePerry();
  const update = useAppUpdate();
  const auto = useAutoUpdate();
  useFocusEffect(updateRowInFront);
  const waiting = update.kind === "waiting";
  useEffect(() => waiting ? restartWhenSent() : undefined, [waiting]);
  const { label, detail, busy, footer } = words(update);
  const ready = update.kind === "available" || update.kind === "ready";
  return (
    <ListSection title="Perry app" footer={footer}>
      <ListActionRow testID="settings-app-update" icon="arrow.down.circle" label={label} detail={detail} detailCalls={ready} loading={busy}
        accessibilityLabel={detail ? `${label}, ${detail}` : label} disabled={!updatesReached(connection) && update.kind !== "ready"}
        onPress={() => { if (ready) void install(); else check(true); }} />
      <ListToggleRow icon="arrow.clockwise" label="Update automatically" value={auto} onValueChange={setAutoUpdate} />
    </ListSection>
  );
}
