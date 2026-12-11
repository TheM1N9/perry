/**
 * A meeting's follow-up email, as the desktop's Follow-up email dialog shows it (components/dashboard/screens/meetings.tsx,
 * FollowUpDialog): drafted by Perry from the finished notes and action items, kept on the meeting, edited here, then
 * copied or opened in the mail app, addressed to the invitees the calendar gave as addresses. Nothing is sent. The first
 * visit asks for a draft; "Draft again" asks for another.
 */
import { Stack, useLocalSearchParams } from "expo-router";
import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import { Linking, Platform, ScrollView, TextInput, View } from "react-native";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { emailsOf, mailtoHref } from "@/convex/lib/meetings";
import { errorText } from "@/lib/format";
import { usePerry } from "~/perry/provider";
import { AppActivityIndicator } from "~/t3/components/ui/AppActivityIndicator";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { Button } from "~/t3/components/ui/Button";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { font } from "~/theme";
import { ConnectionBanner, Empty } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function FollowUp() {
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const { session, connection } = usePerry();
  const { key } = session!.server;
  const offline = connection.status !== "online";
  const view = useOptionalQuery(api.meetings.get, { key, id });
  const draft = useMutation(api.meetings.draftFollowUp);
  const meeting = view.value;
  const followUp = meeting?.followUp;
  const [said, setSaid] = useState<string | null>(null);
  const ask = () => { setSaid(null); void draft({ key, id: meeting!.id }).catch((cause: unknown) => setSaid(errorText(cause))); };
  // The first visit to a finished meeting with no draft asks for one, once.
  const asked = useRef(false);
  useEffect(() => {
    if (!meeting || meeting.status !== "done" || meeting.followUp || offline || asked.current) return;
    asked.current = true;
    void draft({ key, id: meeting.id }).catch((cause: unknown) => setSaid(errorText(cause)));
  }, [meeting, offline, draft, key]);
  const writing = followUp?.state === "writing" || (meeting?.status === "done" && !followUp && !said && !offline);
  return (
    <View className="flex-1 bg-screen">
      <Stack.Screen options={{ title: "Follow-up" }} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerClassName="w-full max-w-[640px] self-center gap-4 px-4 pb-12 pt-3">
        <ConnectionBanner />
        {view.value === undefined && !view.unavailable ? null
          : !meeting ? <Empty title="This meeting isn't here" message={view.unavailable ? "Can't reach Perry." : "It may have been deleted."} />
            : meeting.status !== "done" ? <Text className="text-sm text-foreground-muted">A follow-up is drafted from finished notes.</Text>
              : <>
                {said ? <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{said}</Text> : null}
                {followUp?.state === "failed" ? <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{followUp.error ?? "Couldn't draft this."}</Text> : null}
                {writing ? (
                  <View accessibilityRole="progressbar" accessibilityLabel="Drafting" className="flex-row items-center gap-3 py-4">
                    <AppActivityIndicator colorClassName="accent-icon-muted" />
                    <Text className="text-sm text-foreground-muted">Drafting from your notes…</Text>
                  </View>
                ) : followUp?.body !== undefined ? <Draft key={followUp.at} subject={followUp.subject ?? ""} body={followUp.body} to={emailsOf(meeting.attendees)} /> : null}
                {!writing && !offline ? <Button label={followUp ? (followUp.state === "failed" ? "Try again" : "Draft again") : "Draft follow-up"} tone="outline" size="compact" onPress={ask} /> : null}
              </>}
      </ScrollView>
    </View>
  );
}

function Draft({ subject: first, body: text, to }: { subject: string; body: string; to: string[] }) {
  const theme = useUniwindTheme();
  const [subject, setSubject] = useState(first);
  const [body, setBody] = useState(text);
  const [copied, setCopied] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  const box = { color: theme["--color-foreground"], fontSize: 16, ...font("regular"), ...(Platform.OS === "web" ? { outlineStyle: "none" } as object : {}) };
  return (
    <View className="gap-3">
      <Text className="text-sm text-foreground-muted">{to.length ? `To: ${to.join(", ")}` : "No email addresses on this meeting's invite; add them in your mail app."}</Text>
      <View className="rounded-xl border border-composer-border bg-composer-surface px-3 py-2">
        <TextInput accessibilityLabel="Subject" value={subject} onChangeText={setSubject} maxLength={200} placeholderTextColor={theme["--color-foreground-muted"]} style={box} />
      </View>
      <View className="rounded-xl border border-composer-border bg-composer-surface px-3 py-2">
        <TextInput accessibilityLabel="Email body" value={body} onChangeText={setBody} multiline textAlignVertical="top" placeholderTextColor={theme["--color-foreground-muted"]} style={{ ...box, minHeight: 260 }} />
      </View>
      {said ? <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{said}</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label={copied ? "Copied" : "Copy"} icon="doc.on.doc" tone="outline" size="compact" disabled={!body.trim()}
          onPress={() => { void Clipboard.setStringAsync(`Subject: ${subject}\n\n${body}`).then((ok) => { if (ok === false) setSaid("Couldn't copy."); else { setSaid(null); setCopied(true); } }, () => setSaid("Couldn't copy.")); }} />
        <Button label="Open in mail" tone="primary" size="compact" disabled={!body.trim()}
          onPress={() => { setSaid(null); void Linking.openURL(mailtoHref(to, subject, body)).catch(() => setSaid("No mail app could open this. Copy it instead.")); }} />
      </View>
    </View>
  );
}
