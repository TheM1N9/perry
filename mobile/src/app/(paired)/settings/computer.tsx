/**
 * Settings → On your computer: what Perry has that this app doesn't, in the desktop's own names (its sidebar,
 * components/dashboard/app-sidebar.tsx, and its Settings, lib/settings.ts), one plain line each. They open nothing:
 * they are there to be found on the computer.
 */
import { View } from "react-native";
import { SettingsPage } from "~/settings/page";
import type { AppSymbolName } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { ListRowLayout } from "~/t3/components/ui/ListRowLayout";
import { ListSection } from "~/t3/components/ui/ListSection";

export { ScreenError as ErrorBoundary } from "~/ui";

type Area = { label: string; line: string; icon: AppSymbolName };

/** In the desktop's order: its sidebar and menu, then its Settings' groups. */
const DESKTOP_AREAS: ReadonlyArray<{ title?: string; areas: readonly Area[] }> = [
  { areas: [
    { label: "Riff", line: "Dictate and edit documents", icon: "mic" },
    { label: "Brain", line: "What Perry knows, as pages you can read and write", icon: "brain" },
    { label: "Projects", line: "Instructions and project memory", icon: "folder" },
    { label: "Apps & skills", line: "Connectors and skills", icon: "square.grid.2x2" },
    { label: "Tasks and schedules", line: "Making and changing them", icon: "calendar.badge.clock" },
    { label: "Meeting recording", line: "Taking notes of a call, and note templates", icon: "headphones" },
  ] },
  { title: "Workspace", areas: [
    { label: "General", line: "Perry's name and personality, and the theme", icon: "gearshape" },
    { label: "Engines", line: "Signing in to the AI that does the work", icon: "cube" },
    { label: "Usage", line: "Your plans and how much is left", icon: "chart.bar.xaxis" },
    { label: "Computers", line: "The computers Perry works on", icon: "desktopcomputer" },
    { label: "Devices", line: "Pairing a phone or computer, and removing one", icon: "iphone" },
    { label: "Updates", line: "Installing a new Perry", icon: "arrow.down.circle" },
  ] },
  { title: "Preferences", areas: [
    { label: "Notifications", line: "Quiet hours, a daily limit, and where messages go", icon: "bell.badge" },
    { label: "Desktop pet", line: "The pet on your screen, and its keyboard shortcuts", icon: "face.smiling" },
  ] },
  { title: "Connections", areas: [
    { label: "Telegram", line: "Talking to Perry in Telegram", icon: "bubble.left" },
    { label: "WhatsApp", line: "Talking to Perry in WhatsApp", icon: "text.bubble" },
    { label: "People", line: "Who else may talk to Perry", icon: "person.2" },
  ] },
  { title: "Security", areas: [
    { label: "Access & approvals", line: "What Perry may do without asking you", icon: "person.fill.checkmark" },
    { label: "Logins & secrets", line: "Saved logins and keys", icon: { ios: "lock", android: "lock" } },
    { label: "Dashboard key", line: "The key that opens Perry on a computer", icon: "exclamationmark.shield" },
  ] },
  { title: "System", areas: [
    { label: "Internet", line: "Where Perry looks things up", icon: "globe" },
    { label: "Activity log", line: "What happened, and when", icon: "list.number" },
  ] },
];

export default function OnYourComputer() {
  return (
    <SettingsPage testID="settings-computer-page">
      <Text textRole="footnote" className="px-4 text-foreground-muted">These need a bigger screen or your computer's own permissions. Open Perry on your computer to use them.</Text>
      {DESKTOP_AREAS.map((group, index) => (
        <ListSection key={group.title ?? index} title={group.title}>
          {group.areas.map((area) => (
            <View key={area.label} testID="desktop-area" accessible accessibilityLabel={`${area.label}: ${area.line}`}>
              <ListRowLayout icon={area.icon} label={area.label} description={area.line} />
            </View>
          ))}
        </ListSection>
      ))}
    </SettingsPage>
  );
}
