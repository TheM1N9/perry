/** Settings → Chats (src/settings/chats.tsx). */
import { ChatSettings } from "~/settings/chats";
import { SettingsPage } from "~/settings/page";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function Chats() {
  return <SettingsPage testID="settings-chats-page"><ChatSettings /></SettingsPage>;
}
