/** Settings → Notifications (src/settings/notifications.tsx). */
import { SettingsPage } from "~/settings/page";
import { NotificationSettings } from "~/settings/notifications";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function Notifications() {
  return <SettingsPage testID="settings-notifications-page"><NotificationSettings /></SettingsPage>;
}
