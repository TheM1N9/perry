/**
 * Record a meeting on the phone: Library → Meetings → Record. A title if you want one, then the microphone, a clock,
 * Pause and Stop; Perry writes the meeting up when you stop (src/library/record.ts). It records only what the phone's
 * microphone hears, and says so: a phone can't capture another app's sound.
 */
import { router, Stack } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, BackHandler, Linking, ScrollView, View } from "react-native";
import { useMeetingRecording } from "~/library/record";
import { usePerry } from "~/perry/provider";
import { UPDATE_PERRY_TO_RECORD } from "~/perry/skew";
import { AppText as Text, AppTextInput } from "~/t3/components/ui/AppText";
import { Button } from "~/t3/components/ui/Button";

export { ScreenError as ErrorBoundary } from "~/ui";

const clockOf = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const rest = `${String(Math.floor((seconds % 3600) / 60)).padStart(hours ? 2 : 1, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return hours ? `${hours}:${rest}` : rest;
};

export default function RecordMeeting() {
  const recording = useMeetingRecording();
  const { connection } = usePerry();
  // Known only while connected; when Perry is out of reach the first start says what is wrong.
  const unsupported = connection.status === "online" && !connection.version.phoneRecording;
  const [title, setTitle] = useState("");
  const { phase, doneId } = recording;
  const live = phase === "recording" || phase === "paused" || phase === "finishing";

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

  // Stopped: its notes, which Perry is writing.
  useEffect(() => {
    if (phase === "done" && doneId) router.replace({ pathname: "/meeting/[id]", params: { id: doneId } });
  }, [phase, doneId]);

  return (
    <View className="flex-1 bg-screen">
      {/* Back would leave the recording; Stop ends it. */}
      <Stack.Screen options={{ title: "Record a meeting", headerBackVisible: !live, gestureEnabled: !live }} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 16, maxWidth: 640, width: "100%", alignSelf: "center" }} keyboardShouldPersistTaps="handled">
        {unsupported && !live && phase !== "done" ? <Text accessibilityRole="alert" className="text-base text-foreground">{UPDATE_PERRY_TO_RECORD}</Text> : null}
        {!unsupported && !live && phase !== "done" ? (
          <View className="gap-4">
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
          </View>
        ) : null}

        {live ? (
          <View className="items-center gap-6 pt-6">
            <Text accessibilityLiveRegion="none" accessibilityLabel={`Recording time ${clockOf(recording.elapsedMs)}`} className="font-mono text-6xl tabular-nums text-foreground">{clockOf(recording.elapsedMs)}</Text>
            <Text className="text-base text-foreground-muted">{phase === "recording" ? "Recording" : phase === "paused" ? "Paused" : "Sending the last of it to Perry…"}</Text>
            {phase !== "finishing" ? (
              <View className="w-full gap-3">
                <Button label="Stop and write up" tone="danger" fullWidth onPress={() => void recording.stop()} />
                {phase === "recording"
                  ? <Button label="Pause" tone="outline" fullWidth onPress={() => void recording.pause()} />
                  : <Button label="Continue" tone="primary" fullWidth onPress={() => void recording.resume()} />}
              </View>
            ) : <Button label="Finishing" loading tone="outline" fullWidth onPress={() => {}} />}
            <Text className="text-sm text-foreground-muted">
              {recording.waiting ? `Sending part ${recording.sent + 1}…` : recording.sent ? `${recording.sent} ${recording.sent === 1 ? "part" : "parts"} sent to Perry.` : "Sent to Perry in parts as you go."}
            </Text>
          </View>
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
