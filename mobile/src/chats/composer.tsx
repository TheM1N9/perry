/**
 * Writing to Perry: words, photos, the camera, files, and voice notes held on
 * the mic. Sent while a reply runs, a message steers it, as on the dashboard.
 */
import { useEffect, useState } from "react";
import { Image, Linking, Platform, Pressable, StyleSheet, TextInput, View } from "react-native";
import { font, radius, size, space, TARGET, useColors } from "~/theme";
import { Button, Text } from "~/ui";
import type { LocalFile } from "./files";
import { MAX_FILES, pickFiles, pickPhotos, takePhoto, type Picked } from "./pick";
import { useVoiceNote } from "./voice";

export function Composer({ busy, replying, disabled, onSend, onStop }: {
  /** A message of this chat is still on its way to Perry: one tap sends once (E29). */
  busy: boolean;
  replying: boolean;
  /** Not connected: nothing can be sent. */
  disabled: boolean;
  onSend: (text: string, files: LocalFile[]) => void;
  onStop: () => void;
}) {
  const colors = useColors();
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [problem, setProblem] = useState<{ message: string; settings?: boolean } | null>(null);
  const [attaching, setAttaching] = useState(false);
  const voice = useVoiceNote({
    onSend: (file) => onSend("", [file]),
    onKeep: (file, why) => { setFiles((items) => [...items, file].slice(0, MAX_FILES)); setProblem({ message: why }); },
    onProblem: (message, settings) => setProblem({ message, settings }),
  });

  const add = async (pick: (existing: LocalFile[]) => Promise<Picked>) => {
    setAttaching(false);
    try {
      const picked = await pick(files);
      if (picked.problem) setProblem({ message: picked.problem, settings: /Settings/.test(picked.problem) });
      // The pickers took the limits into account already (pick.ts, admit).
      if (picked.files.length) setFiles((items) => [...items, ...picked.files].slice(0, MAX_FILES));
    } catch (error) {
      setProblem({ message: `Couldn't add that: ${error instanceof Error ? error.message : String(error)}` });
    }
  };

  const text = draft.trim();
  const canSend = !disabled && !busy && (text.length > 0 || files.length > 0);
  const send = () => {
    if (!canSend) return;
    onSend(text, files);
    setDraft(""); setFiles([]); setProblem(null);
  };

  const recording = voice.state.phase === "recording" ? voice.state : null;
  return (
    <View style={[styles.wrap, { borderTopColor: colors.border, backgroundColor: colors.background }]}>
      {problem ? (
        <View accessibilityRole="alert" style={[styles.problem, { backgroundColor: colors.warningSoft }]}>
          <Text style={{ flex: 1, color: colors.warning }}>{problem.message}</Text>
          {problem.settings && Platform.OS !== "web" ? <Button variant="secondary" label="Open Settings" onPress={() => void Linking.openSettings()} /> : null}
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" hitSlop={8} onPress={() => setProblem(null)} style={styles.icon}><Text variant="muted">✕</Text></Pressable>
        </View>
      ) : null}
      {files.length ? (
        <View style={styles.files}>
          {files.map((file, index) => (
            <View key={`${file.uri}-${index}`} style={[styles.file, { backgroundColor: colors.secondary }]}>
              {file.mime.startsWith("image/") ? <Image source={{ uri: file.uri }} style={styles.thumb} accessibilityIgnoresInvertColors /> : null}
              <Text numberOfLines={1} style={{ maxWidth: 140, fontSize: size.sm }}>{file.voice ? "🎙 Voice note" : file.name}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${file.voice ? "the voice note" : file.name}`} hitSlop={8}
                onPress={() => setFiles((items) => items.filter((_, at) => at !== index))} style={styles.icon}><Text variant="muted">✕</Text></Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {attaching ? (
        <View style={styles.attach}>
          <Button variant="secondary" label="Photos" onPress={() => void add(pickPhotos)} />
          {Platform.OS !== "web" ? <Button variant="secondary" label="Camera" onPress={() => void add(takePhoto)} /> : null}
          <Button variant="secondary" label="File" onPress={() => void add(pickFiles)} />
        </View>
      ) : null}
      {/* The mic stays mounted while it is held: the release that sends the voice note comes to it. */}
      <View style={styles.row}>
        {recording ? (
          <RecordingBar startedAt={recording.startedAt} handsFree={recording.handsFree} cancelling={recording.cancelling} onCancel={voice.cancel} onSend={voice.send} />
        ) : (<>
          <Pressable accessibilityRole="button" accessibilityLabel={attaching ? "Close attachments" : "Add photos or files"} accessibilityState={{ expanded: attaching }}
            disabled={disabled || files.length >= MAX_FILES} onPress={() => setAttaching((open) => !open)}
            style={({ pressed }) => [styles.round, { backgroundColor: colors.secondary, opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}>
            <Text style={{ fontSize: size.lg }}>{attaching ? "✕" : "+"}</Text>
          </Pressable>
          <TextInput value={draft} onChangeText={setDraft} multiline placeholder={replying ? "Steer the reply…" : "Message Perry"} placeholderTextColor={colors.mutedForeground}
            accessibilityLabel={replying ? "Message, to steer the reply" : "Message"} editable={!disabled}
            style={[styles.input, font("regular"), { color: colors.foreground, backgroundColor: colors.secondary }]} />
          {replying && !text && !files.length ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Stop the reply" onPress={onStop}
              style={({ pressed }) => [styles.round, { backgroundColor: colors.foreground, opacity: pressed ? 0.7 : 1 }]}>
              <View style={{ width: 12, height: 12, borderRadius: 2, backgroundColor: colors.background }} />
            </Pressable>
          ) : null}
          {text || files.length ? (
            <Pressable accessibilityRole="button" accessibilityLabel={replying ? "Send, to steer the reply" : "Send"} accessibilityState={{ disabled: !canSend, busy }} disabled={!canSend} onPress={send}
              style={({ pressed }) => [styles.round, { backgroundColor: colors.primary, opacity: !canSend ? 0.4 : pressed ? 0.7 : 1 }]}>
              <Text style={{ color: colors.primaryForeground, fontSize: size.lg, ...font("semibold") }}>↑</Text>
            </Pressable>
          ) : null}
        </>)}
        {recording?.handsFree || (!recording && (text || files.length)) ? null : (
          <View {...(disabled ? {} : voice.responder)} accessible accessibilityRole="button" accessibilityLabel="Voice note"
            accessibilityHint="Hold to record, release to send. Slide left to cancel. Tap to record hands-free."
            accessibilityActions={[{ name: "activate" }]} onAccessibilityAction={() => voice.toggle()}
            style={[styles.round, { backgroundColor: voice.state.phase === "idle" ? colors.secondary : colors.brandSoft, opacity: disabled ? 0.4 : 1 }]}>
            <Text style={{ fontSize: size.lg }}>🎙</Text>
          </View>
        )}
      </View>
    </View>
  );
}

function RecordingBar({ startedAt, handsFree, cancelling, onCancel, onSend }: { startedAt: number; handsFree: boolean; cancelling: boolean; onCancel: () => void; onSend: () => void }) {
  const colors = useColors();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <View style={[styles.row, { flex: 1, alignItems: "center" }]} accessibilityLiveRegion="polite">
      <View style={[styles.dotLive, { backgroundColor: colors.destructive }]} />
      <Text accessibilityLabel={`Recording, ${seconds} seconds`} style={{ ...font("mono"), minWidth: 48 }}>{clock}</Text>
      {handsFree ? (
        <>
          <View style={{ flex: 1 }} />
          <Button variant="secondary" label="Cancel" onPress={onCancel} />
          <Button label="Send" onPress={onSend} />
        </>
      ) : (
        <Text variant="muted" style={{ flex: 1, textAlign: "center", color: cancelling ? colors.destructive : colors.mutedForeground }}>
          {cancelling ? "Release to cancel" : "‹ Slide left to cancel · release to send"}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: space[3], paddingTop: space[2], paddingBottom: space[2], gap: space[2] },
  row: { flexDirection: "row", alignItems: "flex-end", gap: space[2], minHeight: TARGET },
  input: { flex: 1, minHeight: TARGET, maxHeight: 160, borderRadius: radius.xl, paddingHorizontal: space[3], paddingTop: 11, paddingBottom: 11, fontSize: size.base },
  round: { width: TARGET, height: TARGET, borderRadius: TARGET / 2, alignItems: "center", justifyContent: "center" },
  icon: { minWidth: 28, minHeight: 28, alignItems: "center", justifyContent: "center" },
  problem: { flexDirection: "row", alignItems: "center", gap: space[2], padding: space[2], borderRadius: radius.lg },
  files: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  file: { flexDirection: "row", alignItems: "center", gap: space[1], paddingLeft: space[2], borderRadius: radius.md },
  thumb: { width: 32, height: 32, borderRadius: radius.sm },
  attach: { flexDirection: "row", gap: space[2] },
  dotLive: { width: 10, height: 10, borderRadius: 5, alignSelf: "center" },
});
