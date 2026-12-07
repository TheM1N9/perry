/**
 * A voice note's controls: the mic, held to record (voice.ts), and the bar shown while it records. Chats don't offer
 * them for now; Riff's dictation is where the mic goes.
 */
import { useEffect, useState } from "react";
import { View } from "react-native";
import { ComposerToolbarButton } from "~/t3/components/ComposerToolbar";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import type { useVoiceNote } from "./voice";

/** Stays mounted while it is held: the release that ends the recording comes to it. */
export function MicButton({ voice, disabled }: { voice: ReturnType<typeof useVoiceNote>; disabled: boolean }) {
  return (
    <View {...(disabled ? {} : voice.responder)} accessible accessibilityRole="button" accessibilityLabel="Voice note"
      accessibilityHint="Hold to record, release to send. Slide left to cancel. Tap to record hands-free."
      accessibilityState={{ disabled }} accessibilityActions={disabled ? [] : [{ name: "activate" }]} onAccessibilityAction={disabled ? undefined : () => voice.toggle()}
      className="size-[44px] shrink-0 items-center justify-center" style={{ opacity: disabled ? 0.4 : 1 }}>
      <View className={voice.state.phase === "idle" ? "size-[30px] items-center justify-center rounded-full" : "size-[30px] items-center justify-center rounded-full bg-danger"}>
        <SymbolView name="mic" size={18} tintColorClassName={voice.state.phase === "idle" ? "accent-icon" : "accent-danger-foreground"} type="monochrome" />
      </View>
    </View>
  );
}

export function RecordingBar({ startedAt, handsFree, cancelling, onCancel, onSend }: { startedAt: number; handsFree: boolean; cancelling: boolean; onCancel: () => void; onSend: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <View className="min-h-[44px] flex-1 flex-row items-center gap-2 pl-4 pr-1" accessibilityLiveRegion="polite">
      <View className="size-2.5 rounded-full bg-danger" />
      <Text accessibilityLabel={`Recording, ${seconds} seconds`} className="min-w-12 font-mono text-sm tabular-nums text-foreground">{clock}</Text>
      {handsFree ? (
        <View className="flex-1 flex-row items-center justify-end gap-2">
          <ComposerToolbarButton label="Cancel" showChevron={false} onPress={onCancel} />
          <ComposerToolbarButton label="Send" variant="primary" showChevron={false} onPress={onSend} />
        </View>
      ) : (
        <Text className={cancelling ? "flex-1 text-center text-sm text-danger-foreground" : "flex-1 text-center text-sm text-foreground-muted"}>
          {cancelling ? "Release to cancel" : "‹ Slide left to cancel · release to send"}
        </Text>
      )}
    </View>
  );
}
