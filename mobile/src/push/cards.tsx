/** What the Board says about notifications. Settings → Notifications says the rest (src/settings/notifications.tsx). */
import { useState } from "react";
import { Linking } from "react-native";
import { Button, Notice } from "~/ui";
import { usePush } from "./push";

const DENIED = "Notifications are off for Perry. Turn them on in this phone's settings to hear when Perry needs you.";
const openSettings = () => { void Linking.openSettings(); };

/** On the Board: the offer to turn push on, or that it was refused (E40). */
export function PushCard() {
  const { status, turnOn } = usePush();
  const [asking, setAsking] = useState(false);
  if (status.kind === "denied") {
    return <Notice message={DENIED}><Button variant="secondary" label="Open phone settings" onPress={openSettings} /></Notice>;
  }
  if (status.kind !== "ask") return null;
  return (
    <Notice tone="quiet" message="Get a notification when Perry needs your approval or an answer.">
      <Button label="Turn on notifications" busy={asking} onPress={() => { setAsking(true); void turnOn().finally(() => setAsking(false)); }} />
    </Notice>
  );
}
