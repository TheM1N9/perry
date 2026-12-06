/**
 * The full dashboard, signed in as this phone (src/dashboard/view.tsx), on a page of its own opened from Settings:
 * a phone's tab bar holds five, which Chats, Board, To-dos, Library and Settings take. PR8 replaces it.
 */
import { DashboardView } from "~/dashboard/view";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function Dashboard() {
  return <DashboardView />;
}
