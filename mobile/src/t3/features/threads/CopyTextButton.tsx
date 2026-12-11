// From T3 Code's apps/mobile/src/features/threads/CopyTextButton.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: the copy and its haptic, after the copy has resolved, are inline (T3's lib/copyTextWithHaptic.ts), the "Copied" tick ends on a
// timer cleared on unmount (for T3's deadline clock), a failed copy says so in a plain alert, and the web's refused
// write counts as failed.
import * as Clipboard from "expo-clipboard";
import { haptic } from "~/ui/haptic";
import { memo, useEffect, useState } from "react";
import { Alert, Pressable, type ColorValue } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useGT } from "../../lib/gt";

const COPY_FEEDBACK_DURATION_MS = 1200;

async function tryCopyTextWithHaptic(value: string): Promise<boolean> {
  let copied: boolean;
  try {
    // Perry: the web reports a refused write by returning false.
    copied = await Clipboard.setStringAsync(value);
  } catch {
    copied = false;
  }
  // Felt once the copy is known: a tick when it worked, a buzz when it didn't.
  (copied ? haptic.success : haptic.error)();
  return copied;
}

export const CopyTextButton = memo(function CopyTextButton(props: {
  readonly accessibilityLabel: string;
  readonly text: string;
  readonly tintColor?: ColorValue;
  readonly copiedTintColor?: ColorValue;
  readonly iconSize?: number;
  readonly buttonSize?: number;
}) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPY_FEEDBACK_DURATION_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={copied ? gt`Copied` : props.accessibilityLabel}
      disabled={props.text.length === 0}
      hitSlop={8}
      onPress={async () => {
        if (!(await tryCopyTextWithHaptic(props.text))) {
          Alert.alert(gt`Could not copy`, gt`Try again.`);
          return;
        }
        setCopied(true);
      }}
      style={({ pressed }) => ({
        width: props.buttonSize ?? 30,
        height: props.buttonSize ?? 30,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 9,
        opacity: pressed ? 0.52 : 1,
      })}
    >
      <SymbolView
        name={
          copied
            ? { ios: "checkmark", android: "check" }
            : { ios: "doc.on.doc", android: "content_copy" }
        }
        size={props.iconSize ?? 13}
        tintColor={copied ? (props.copiedTintColor ?? props.tintColor) : props.tintColor}
        tintColorClassName={props.tintColor ? undefined : "accent-foreground"}
        type="monochrome"
      />
    </Pressable>
  );
});
