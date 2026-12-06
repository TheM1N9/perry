import { SettingsButton } from "~/settings/button";
import { TabStack } from "~/ui/tab-stack";

export default function Layout() {
  return <TabStack title="Chats" options={{ headerLeft: () => <SettingsButton /> }} />;
}
