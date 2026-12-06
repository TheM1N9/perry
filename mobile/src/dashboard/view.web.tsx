/**
 * The dashboard's page in a browser, the app's web build. A browser has no web
 * view, and the dashboard's pages refuse to be framed (frame-ancestors 'none'
 * in proxy.ts and next.config.mjs), so the page opens the dashboard in a tab of
 * its own, signed in as this phone the same way the native view is (page.ts):
 * the phone's own key in the fragment, traded for a device session and scrubbed
 * from the address. Never the owner key.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { usePerry } from "~/perry/provider";
import { Button, Empty, Loading, Screen } from "~/ui";
import { meetingPath, signInUrl } from "./page";

export function DashboardView() {
  const { session, connection } = usePerry();
  const { url: server, key } = session!.server;
  const [path, setPath] = useState("/");

  // A "meeting notes ready" notification opens `/dashboard?meeting=<id>`: the button opens that meeting's page.
  const { meeting } = useLocalSearchParams<{ meeting?: string }>();
  useEffect(() => {
    if (meeting === undefined) return;
    const target = meetingPath(meeting);
    if (target) setPath(target);
    router.setParams({ meeting: undefined });
  }, [meeting]);

  // The address holds the key, so it is made only once this server has shown it is the paired Perry (E10).
  const reachable = connection.status === "online" && session!.gate.calls;
  const open = () => {
    window.open(signInUrl(server, key, path), "_blank", "noopener");
    setPath("/");
  };

  return (
    <Screen>
      {reachable
        ? (
          <Empty title="The dashboard opens in its own tab" message="In a browser, the full dashboard can't be shown inside the app. It opens signed in as this phone, with what this phone may do.">
            <Button label={path === "/" ? "Open the dashboard" : "Open the meeting's notes"} onPress={open} />
          </Empty>
        )
        : <Loading label="Waiting for Perry" />}
    </Screen>
  );
}
