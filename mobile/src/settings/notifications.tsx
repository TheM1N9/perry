/**
 * Settings → Notifications: whether this phone gets push and why not (turning it on, or the phone's own settings when
 * it was refused), whether previews show, and what this phone is told about (the `notify` settings Perry keeps for
 * the device), each a switch. `push:setPrefs` changes the ones named and answers with all of them, so naming none
 * reads them.
 */
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { Linking } from "react-native";
import { BackendError } from "@/client/backend";
import { useConvex } from "@/client/react";
import { errorText } from "@/lib/format";
import { usePerry } from "~/perry/provider";
import { usePush } from "~/push/push";
import { BACK } from "~/settings/chats";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { ListActionRow } from "~/t3/components/ui/ListActionRow";
import { ListRowLayout } from "~/t3/components/ui/ListRowLayout";
import { ListSection } from "~/t3/components/ui/ListSection";
import { ListToggleRow } from "~/t3/components/ui/ListToggleRow";

const SETTINGS = [
  { name: "approvals", label: "Approvals", detail: "Perry is waiting for you to allow something.", initial: true },
  { name: "questions", label: "Questions", detail: "Perry asked you something.", initial: true },
  { name: "replies", label: "Finished replies", detail: "A long reply finished in a chat you weren't looking at.", initial: true },
  { name: "todos", label: "To-do reminders", detail: "A to-do is due.", initial: true },
  { name: "meetings", label: "Meeting notes", detail: "Notes from a meeting are ready.", initial: true },
  { name: "health", label: "Problems", detail: "Perry can't work until you act, like an engine signed out or your computer offline.", initial: true },
  { name: "news", label: "Good news", detail: "A problem fixed, like an engine signed in again or a computer back online.", initial: true },
  { name: "headsUps", label: "Heads-ups", detail: "A meeting moved or cancelled, its brief just before it starts, and what you said you'd do.", initial: true },
  { name: "briefs", label: "Daily brief", detail: "What is on today, once a day.", initial: true },
  { name: "alsoChannels", label: "Telegram and WhatsApp too", detail: "Send them there as well as to this phone.", initial: false },
] as const;

type Name = (typeof SETTINGS)[number]["name"];
type Prefs = Partial<Record<Name, boolean>>;

/** Why this phone has no notification settings, as the owner should hear it. */
function reason(error: unknown): string {
  if (error instanceof BackendError && error.status === 404) return "Update Perry on your computer to choose notifications here.";
  if (error instanceof BackendError && /paired phone/i.test(error.message)) return "Pair this phone with a code from Settings → Devices on your computer to choose its notifications.";
  return errorText(error);
}

export function NotificationSettings() {
  const { session, connection } = usePerry();
  const client = useConvex();
  const push = usePush();
  const { key } = session!.server;
  const online = connection.status === "online";
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [saving, setSaving] = useState<Name | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Moves when a save starts and when it ends: a read that overlapped one may hold what was there before. */
  const saves = useRef(0);

  const send = useCallback(async (notify: Prefs) => {
    const { value } = await client.call<{ notify: Prefs }>("push:setPrefs", { key, notify }, { timeoutMs: 15_000 });
    return value.notify;
  }, [client, key]);

  // Read each time the tab is opened, and again each time Perry is back (`connection` is reported anew then,
  // also after the background, when it still read online while nothing could be sent).
  useFocusEffect(useCallback(() => {
    if (connection.status !== "online") return;
    let current = true;
    const before = saves.current;
    const fresh = () => current && saves.current === before;
    send({}).then(
      (all) => { if (fresh()) { setPrefs(all); setProblem(null); } },
      (error: unknown) => { if (fresh()) setProblem(reason(error)); },
    );
    return () => { current = false; };
  }, [connection, send]));

  const change = (name: Name, value: boolean) => {
    setPrefs((before) => ({ ...before, [name]: value }));
    setSaving(name);
    setProblem(null);
    saves.current += 1;
    send({ [name]: value })
      .then(setPrefs, (error: unknown) => {
        setPrefs((before) => ({ ...before, [name]: !value }));
        setProblem(`Couldn't save that: ${reason(error)}`);
      })
      .finally(() => { saves.current += 1; setSaving(null); });
  };

  const shown = push.status.kind !== "server";
  return (
    <>
      <PushStatus />
      {!shown ? null : prefs ? (
        <ListSection title="Notify this phone about" footer={problem ?? (online ? undefined : BACK)}>
          {SETTINGS.map((setting) => (
            <ListToggleRow key={setting.name} label={setting.label} description={setting.detail}
              value={prefs[setting.name] ?? setting.initial} disabled={!online || saving !== null} onValueChange={(value) => change(setting.name, value)} />
          ))}
        </ListSection>
      ) : (
        <Text textRole="footnote" accessibilityLiveRegion="polite" className="px-4 text-foreground-muted">
          {problem ?? (online ? "Checking…" : "Shown once Perry is connected.")}
        </Text>
      )}
    </>
  );
}

const STATE = { checking: "Checking…", ask: "Not turned on", denied: "Off in this phone's settings", on: "On", unavailable: "Off", server: "Off", error: "Not set up yet" };

/** Whether this phone gets push, and why not (E43); the previews switch while it does. */
function PushStatus() {
  const { status, turnOn, setPreviews } = usePush();
  const online = usePerry().connection.status === "online";
  const [asking, setAsking] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const why = status.kind === "unavailable" || status.kind === "server" ? `${status.reason} The Board still works.`
    : status.kind === "error" ? `${status.reason} The app tries again when it reconnects.`
    : status.kind === "on" && refused ? refused : undefined;
  const changePreviews = (value: boolean) => {
    setRefused(null);
    setPreviewing(true);
    setPreviews(value)
      .catch((error: unknown) => setRefused(`Couldn't change notification previews: ${errorText(error)}`))
      .finally(() => setPreviewing(false));
  };
  return (
    <ListSection footer={why}>
      {/* Not "Checking…" while Perry can't be reached: nothing is being checked then. */}
      <ListRowLayout icon="bell.badge" label="Notifications" detail={status.kind === "checking" && !online ? undefined : STATE[status.kind]} />
      {status.kind === "ask" ? <ListActionRow label="Turn on notifications" loading={asking} onPress={() => { setAsking(true); void turnOn().finally(() => setAsking(false)); }} /> : null}
      {status.kind === "denied" ? <ListActionRow label="Open phone settings" onPress={() => { void Linking.openSettings(); }} /> : null}
      {status.kind === "on" && status.previews !== undefined ? (
        <ListToggleRow label="Show previews in notifications" value={status.previews} disabled={!online || previewing} onValueChange={changePreviews} />
      ) : null}
    </ListSection>
  );
}
