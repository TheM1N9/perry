import { useEffect, useRef, useState } from "react";
import { AppState, Linking, Platform } from "react-native";
import { api } from "@/convex/_generated/api";
import { useAsk } from "~/board/ask";
import { ensureNotifications } from "~/intents/notify";
import { usePerry } from "~/perry/provider";
import { unencrypted } from "~/perry/server";
import { allowPhone, android, broadcast, localAccess, stopPhone } from "~/phone/access";
import { usePush } from "~/push/push";
import { SettingsPage } from "~/settings/page";
import { ListActionRow } from "~/t3/components/ui/ListActionRow";
import { ListSection } from "~/t3/components/ui/ListSection";
import { ListToggleRow } from "~/t3/components/ui/ListToggleRow";

export { ScreenError as ErrorBoundary } from "~/ui";

const disclosure = "Perry uses Android Accessibility to read visible text and controls in other apps, including private messages. It sends this information to your paired Perry for the chat and its AI engine. With your approval, Perry can tap controls, type, scroll, go Back or Home and open notifications. Stop in Phone access settings or from the notification while Perry is using this phone.";

export default function Phone() {
  const { session, connection } = usePerry();
  const { server, client } = session!;
  const [ask, sheet] = useAsk();
  const push = usePush();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [on, setOn] = useState(localAccess);
  const [status, setStatus] = useState(() => android?.phoneStatus());
  const alive = useRef(false);
  const refresh = () => { setOn(localAccess()); setStatus(android?.phoneStatus()); };
  useEffect(() => {
    alive.current = true;
    const listener = AppState.addEventListener("change", state => { if (state === "active") { refresh(); setProblem(""); } });
    const statusChange = android?.addListener("onPhoneStatus", refresh);
    return () => { alive.current = false; listener.remove(); statusChange?.remove(); };
  }, []);
  const urls = server.urls.filter(url => !unencrypted(url));
  const secure = !unencrypted(server.url) && urls.length > 0;
  const change = async (enabled: boolean) => {
    setProblem("");
    setBusy(true);
    try {
      if (!enabled) {
        try { stopPhone(); refresh(); }
        finally { await client.mutation(api.phoneUse.configure, { key: server.key, platform: android ? "android" : "ios", enabled: false }); }
        return;
      }
      if (android && (!await ensureNotifications(true) || !android.phoneStatus().notifications)) {
        setProblem("Allow notifications and turn on “Reply in progress” so Stop is always available.");
        return;
      }
      if (android && (push.status.kind === "ask" || push.status.kind === "denied")) await push.turnOn();
      if (!alive.current) return;
      const grant = await client.mutation(api.phoneUse.configure, { key: server.key, platform: android ? "android" : "ios", enabled });
      if (alive.current) {
        try {
          allowPhone(grant.generation, grant.frame, grant.device, server.serverId, urls);
        } catch (error) {
          try { stopPhone(); refresh(); }
          finally { await client.mutation(api.phoneUse.stop, { key: server.key, generation: grant.generation }); }
          throw error;
        }
        if (android && !android.phoneStatus().accessibility) android.openAccessibility();
      } else {
        await client.mutation(api.phoneUse.stop, { key: server.key, generation: grant.generation });
      }
    } catch {
      setProblem(enabled ? "Couldn’t set up phone access. Check your connection and update Perry on both devices." : "Couldn’t confirm Stop. Check your connection and stop screen sharing on this phone.");
    } finally {
      if (alive.current) { refresh(); setBusy(false); }
    }
  };
  const share = () => {
    try { android?.shareScreen(); }
    catch { refresh(); setProblem("Couldn’t start screen sharing. Check phone access and try again."); }
  };
  const toggle = (enabled: boolean) => {
    if (enabled && android) ask({ title: "Allow Perry to use Accessibility?", message: disclosure, choice: { label: "I agree" }, onChoose: () => { void change(true); } });
    else void change(enabled);
  };
  return (
    <SettingsPage testID="settings-phone-page">
      <ListSection footer={problem || (!secure ? "Connect over HTTPS or Tailscale to use phone access." : android
        ? "Turn off to stop. Your chat’s access setting applies. You approve each tap, edit and scroll, even in Full."
        : "Turn off to stop. Perry can see only what you share. It can’t tap, type or read controls in other apps.")}>
        <ListToggleRow icon="iphone" label={on ? "Phone access" : "Allow phone access"} value={on} disabled={busy || (!on && (!secure || connection.status !== "online" || (Platform.OS === "android" && !android)))} onValueChange={toggle} />
        {android && !status?.notifications ? <ListActionRow label="Notification settings" onPress={() => { void Linking.openSettings(); }} /> : null}
      </ListSection>
      {android ? <>
        {on ? <ListSection footer={push.status.kind === "on"
          ? "Choose Perry in Android’s Accessibility settings to read and use other apps."
          : "To reach this phone while you’re in another app, set up push in Settings → Notifications."}>
          <ListActionRow label="Accessibility" detail={status?.accessibility ? "On" : "Set up"} onPress={() => android?.openAccessibility()} />
        </ListSection> : null}
        <ListSection footer="For pictures, Android asks what you want to share each time. Private details may be visible. Stop sharing from the status bar.">
          <ListActionRow label={status?.sharing ? "Sharing screen" : "Share screen"} disabled={!on || !!status?.sharing} onPress={share} />
        </ListSection>
      </> : (
        <ListSection footer={broadcast
          ? "Your chat and its AI engine receive requested pictures. Only Shortcuts you confirm can act in apps."
          : "This build has no broadcast or share extension. Attach a screenshot in chat. You can still run Shortcuts you confirm."}>
          {broadcast ? <ListActionRow label="How to share your screen" onPress={() => ask({
            title: "Share screen with Perry",
            message: "In Control Center, hold Screen Recording. Choose “Share screen with Perry” and start the broadcast. Tap the red recording indicator to stop. You can also share a screenshot or recording from Photos.",
          })} /> : null}
          <ListActionRow label="How to use Shortcuts" onPress={() => ask({
            title: "Run a Shortcut",
            message: "Create a Shortcut with actions the app offers. Ask Perry to run it by name, then open Perry on this iPhone to confirm. Once it starts, stop it in Shortcuts.",
          })} />
        </ListSection>
      )}
      {sheet}
    </SettingsPage>
  );
}
