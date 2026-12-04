import { usePerry } from "~/perry/provider";
import { Empty, Screen, Text } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

/** The web view signed in as this device is the dashboard stream's (M4). */
export default function Dashboard() {
  const url = usePerry().session!.server.url;
  return (
    <Screen>
      <Empty title="Not in the app yet" message="The full dashboard is on your computer, and in a browser at:">
        <Text variant="mono" selectable>{url}</Text>
      </Empty>
    </Screen>
  );
}
