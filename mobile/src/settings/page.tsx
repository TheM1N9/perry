/**
 * What Settings' pages share: the scrolling page their grouped sections sit on, as T3 Code's settings screens lay
 * them out (src/t3/features/settings), and the words for where things stand.
 */
import type { ReactNode } from "react";
import { ScrollView } from "react-native";
import type { Connection } from "~/perry/connection";
import type { PushStatus } from "~/push/push";
import { useColors } from "~/theme";

export function SettingsPage({ children, testID }: { children: ReactNode; testID?: string }) {
  const colors = useColors();
  return (
    <ScrollView testID={testID} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerClassName="w-full max-w-[640px] self-center gap-6 px-4 pb-10 pt-4">
      {children}
    </ScrollView>
  );
}

/** The connection to Perry in a word or two. */
export function connectionWord(connection: Connection): string {
  switch (connection.status) {
    case "online": return "Connected";
    case "connecting":
    case "restarting": return "Reconnecting…";
    case "offline": return "Can't reach";
    case "unauthorized": return "A different Perry";
    case "outdated": return "Needs an update";
  }
}

/** Whether this phone gets notifications, in a word. */
export function pushWord(status: PushStatus): string {
  switch (status.kind) {
    case "checking": return "Checking…";
    case "on": return "On";
    case "error": return "Not set up yet";
    default: return "Off";
  }
}
