/**
 * The Board's buttons. T3's Button at its sizes, with a secondary choice drawn as PR3's docked approval card draws
 * Decline (src/t3/features/threads/PendingApprovalCard.tsx, OutlinedButton), outlined on a surface that shows in both
 * themes (the `control` colours, lighter than a card in the dark), and a disabled button an outline only, its words
 * muted, rather than fading into its card.
 */
import { Pressable } from "react-native";
import { AppActivityIndicator } from "~/t3/components/ui/AppActivityIndicator";
import { AppText } from "~/t3/components/ui/AppText";
import { cn } from "~/t3/lib/cn";

const TONES = {
  primary: ["bg-primary", "text-primary-foreground"],
  outline: ["border border-control-border bg-control", "text-secondary-foreground"],
  danger: ["bg-danger", "text-danger-foreground"],
} as const;

export function Action({ label, accessibilityLabel, onPress, tone = "outline", disabled = false, loading = false, fullWidth = false, testID }: {
  label: string; accessibilityLabel?: string; onPress: () => void; tone?: keyof typeof TONES; disabled?: boolean; loading?: boolean; fullWidth?: boolean; testID?: string;
}) {
  const off = disabled || loading;
  const [surface, text] = TONES[tone];
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled: off, busy: loading }} disabled={off} onPress={onPress}
      className={cn("min-h-[44px] flex-row items-center justify-center gap-2 rounded-full px-6 active:opacity-70 android:min-h-[48px]",
        fullWidth ? "w-full" : "self-start", off ? "border border-control-border bg-transparent" : surface)}>
      {loading ? <AppActivityIndicator colorClassName="accent-foreground-muted" /> : null}
      <AppText className={cn("min-w-0 shrink text-center font-t3-medium", off ? "text-foreground-muted" : text)}>{label}</AppText>
    </Pressable>
  );
}
