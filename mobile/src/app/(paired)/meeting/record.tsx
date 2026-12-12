/**
 * Record a meeting on the phone: Library → Meetings → Record. A title if you want one, then the microphone, a clock,
 * Pause and Stop; Perry writes the meeting up when you stop (src/library/record.ts). It records only what the phone's
 * microphone hears, and says so: a phone can't capture another app's sound.
 */
import { router, Stack } from "expo-router";
import { memo, useEffect, type MutableRefObject, useState } from "react";
import { Alert, BackHandler, Linking, ScrollView, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useNotesCommands } from "~/intents/notes";
import { useRecordingActivity } from "~/library/live-activity";
import { NOTES_MAX_CHARS, useRecordingNotes, useSendKeptNotes } from "~/library/notes";
import { useMeetingRecording } from "~/library/record";
import { usePerry } from "~/perry/provider";
import { UPDATE_PERRY_TO_RECORD } from "~/perry/skew";
import { AppText as Text, AppTextInput } from "~/t3/components/ui/AppText";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { Button } from "~/t3/components/ui/Button";

export { ScreenError as ErrorBoundary } from "~/ui";

const clockOf = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const rest = `${String(Math.floor((seconds % 3600) / 60)).padStart(hours ? 2 : 1, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return hours ? `${hours}:${rest}` : rest;
};

/** How long "Sent" shows before the notes open. */
const DONE_MS = 900;

// What comes in fades in and what goes fades out (Reduce Motion, which reanimated reads from the system, skips both).
const IN = FadeIn.duration(200);
const OUT = FadeOut.duration(120);

/**
 * Notes during the recording, a line at a time; each line's time is kept so the write-up sets it beside what was said then.
 * It is a box of its own so a keystroke draws this and not the clock above it, and the clock does not draw it.
 */
const RecordingNotes = memo(function RecordingNotes({ serverId, serverKey, id, sendNotes }: { serverId: string; serverKey: string; id: string; sendNotes: MutableRefObject<(() => Promise<void>) | null> }) {
  const { text, edit, flush, unsupported, changed } = useRecordingNotes(serverId, serverKey, id);
  useEffect(() => {
    sendNotes.current = flush;
    return () => { if (sendNotes.current === flush) sendNotes.current = null; };
  }, [sendNotes, flush]);
  return (
    <View className="w-full gap-2">
      <AppTextInput
        testID="record-notes" accessibilityLabel="Meeting notes" placeholder="Notes: each line is set beside what was said when you wrote it" value={text} onChangeText={edit}
        multiline maxLength={NOTES_MAX_CHARS} textAlignVertical="top" autoCorrect
        className="min-h-40 rounded-2xl border border-control-border bg-control px-4 py-3 text-base"
      />
      {changed ? <Text accessibilityRole="alert" className="text-sm text-warning-foreground">These notes were changed on your computer, so what you type here is no longer saved there.</Text> : null}
      {unsupported && !changed ? <Text accessibilityRole="alert" className="text-sm text-warning-foreground">Update Perry on your computer to keep notes with the recording.</Text> : null}
    </View>
  );
});

export default function RecordMeeting() {
  const recording = useMeetingRecording();
  const { connection, session } = usePerry();
  const { serverId, key } = session!.server;
  // Known only while connected; when Perry is out of reach the first start says what is wrong.
  const unsupported = connection.status === "online" && !connection.version.phoneRecording;
  const [title, setTitle] = useState("");
  const { phase, doneId } = recording;
  useRecordingActivity(recording);
  const live = phase === "recording" || phase === "paused" || phase === "finishing";
  // Notes a recording left unsent (the app was closed meanwhile) go now, once, and are forgotten.
  useSendKeptNotes(serverId, key, phase === "idle");
  // Siri's "Start taking notes" opens this screen and starts; "Stop taking notes" stops (src/intents/notes.ts).
  useNotesCommands(recording, live);

  // Android's back button ignores the header and gesture options: while recording it asks, and never leaves silently.
  const { stop } = recording;
  useEffect(() => {
    if (!live) return;
    const press = BackHandler.addEventListener("hardwareBackPress", () => {
      if (phase !== "finishing") {
        Alert.alert("Stop recording?", "Perry will write the meeting up from what you've recorded so far.", [
          { text: "Keep recording", style: "cancel" },
          { text: "Stop and write up", style: "destructive", onPress: () => void stop() },
        ]);
      }
      return true;
    });
    return () => press.remove();
  }, [live, phase, stop]);

  // Stopped: its notes, which Perry is writing, after a moment of saying so.
  useEffect(() => {
    if (phase !== "done" || !doneId) return;
    const timer = setTimeout(() => router.replace({ pathname: "/meeting/[id]", params: { id: doneId } }), DONE_MS);
    return () => clearTimeout(timer);
  }, [phase, doneId]);

  return (
    <View className="flex-1 bg-screen">
      {/* Back would leave the recording; Stop ends it. */}
      <Stack.Screen options={{ title: "Record a meeting", headerBackVisible: !live, gestureEnabled: !live }} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 16, maxWidth: 640, width: "100%", alignSelf: "center" }} keyboardShouldPersistTaps="handled">
        {unsupported && !live && phase !== "done" ? <Text accessibilityRole="alert" className="text-base text-foreground">{UPDATE_PERRY_TO_RECORD}</Text> : null}
        {!unsupported && !live && phase !== "done" ? (
          <Animated.View entering={IN} exiting={OUT} className="gap-4">
            <Text className="text-base text-foreground">Perry writes the meeting up when you stop, like the ones the desktop pet records.</Text>
            <AppTextInput
              testID="record-title" accessibilityLabel="Meeting title" placeholder="Title (optional)" value={title} onChangeText={setTitle}
              maxLength={160} returnKeyType="done" editable={phase === "idle"}
              className="min-h-[50px] rounded-2xl border border-control-border bg-control px-4 text-base"
            />
            <Button label="Start recording" tone="primary" fullWidth loading={phase === "starting"} onPress={() => void recording.start(title)} />
            <Text className="text-sm text-foreground-muted">
              This records the phone's microphone only. iPhone and Android don't let an app hear another app's sound, so a call is heard only if it's on speaker, or you're in the room. Recording continues with the screen off.
            </Text>
          </Animated.View>
        ) : null}

        {phase === "done" ? (
          <Animated.View entering={IN} accessibilityLiveRegion="polite" className="items-center gap-3 pt-10">
            <SymbolView name="checkmark.circle.fill" size={48} tintColorClassName="accent-primary-text" type="monochrome" />
            <Text className="text-base text-foreground">Sent to Perry. It's writing the meeting up.</Text>
          </Animated.View>
        ) : null}

        {live ? (
          <Animated.View entering={IN} exiting={OUT} className="items-center gap-6 pt-6">
            <Text accessibilityLiveRegion="none" accessibilityLabel={`Recording time ${clockOf(recording.elapsedMs)}`} className="font-mono text-6xl tabular-nums text-foreground">{clockOf(recording.elapsedMs)}</Text>
            <Text className="text-base text-foreground-muted">{phase === "recording" ? "Recording" : phase === "paused" ? "Paused" : "Sending the last of it to Perry…"}</Text>
            {phase !== "finishing" ? (
              <View className="w-full gap-3">
                {phase === "recording"
                  ? <Button label="Pause" tone="outline" fullWidth onPress={() => void recording.pause()} />
                  : <Button label="Continue" tone="primary" fullWidth onPress={() => void recording.resume()} />}
                <Button label="Stop and write up" tone="danger" fullWidth onPress={() => void recording.stop()} />
              </View>
            ) : <Button label="Finishing" loading tone="outline" fullWidth onPress={() => {}} />}
            {recording.meetingId ? <RecordingNotes serverId={serverId} serverKey={key} id={recording.meetingId} sendNotes={recording.sendNotes} /> : null}
            <Text className="text-sm text-foreground-muted">
              {recording.waiting ? `Sending part ${recording.sent + 1}…` : recording.sent ? `${recording.sent} ${recording.sent === 1 ? "part" : "parts"} sent to Perry.` : "Sent to Perry in parts as you go."}
            </Text>
          </Animated.View>
        ) : null}

        {recording.notice ? <Text accessibilityRole="alert" className="text-sm text-warning-foreground">{recording.notice}</Text> : null}
        {recording.problem ? (
          <View className="gap-3">
            <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{recording.problem.message}</Text>
            {recording.problem.settings ? <Button label="Open Settings" tone="outline" onPress={() => void Linking.openSettings()} /> : null}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
