// From T3 Code's apps/mobile/src/features/settings/SettingsAboutRouteScreen.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: the app's and Perry's versions and Perry's build, with no update check, licenses or diagnostics.
/** Settings → About: this app's version, with the build an update brought, and the version and build of Perry on the computer once it has answered. */
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { MASCOT_CREDIT } from "~/credits";
import { usePerry } from "~/perry/provider";
import { SettingsPage } from "~/settings/page";
import { ListRowLayout } from "~/t3/components/ui/ListRowLayout";
import { ListSection } from "~/t3/components/ui/ListSection";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function About() {
  const { connection } = usePerry();
  // The commit an update was made from (scripts/app-update.mjs); the app as installed names none.
  const build = (Updates.manifest as { extra?: { perry?: { commit?: string } } } | undefined)?.extra?.perry?.commit;
  const version = connection.status === "online" ? connection.version : null;
  return (
    <SettingsPage testID="settings-about-page">
      <ListSection title="This phone" footer={MASCOT_CREDIT}>
        <ListRowLayout icon="iphone" label="Perry app" detail={Constants.expoConfig?.version ?? ""} />
        {build ? <ListRowLayout icon="git.commit" label="Build" detail={build.slice(0, 7)} /> : null}
      </ListSection>
      <ListSection title="Your computer" footer={version ? undefined : "Shown once Perry is connected."}>
        <ListRowLayout icon="desktopcomputer" label="Perry" detail={version?.perryVersion || "—"} />
        <ListRowLayout icon="git.commit" label="Build" detail={version?.commit ? version.commit.slice(0, 7) : "—"} />
      </ListSection>
    </SettingsPage>
  );
}
