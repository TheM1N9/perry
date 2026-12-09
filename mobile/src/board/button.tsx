/**
 * The Board's buttons: T3's Button (src/t3/components/ui/Button.tsx) as the Board names its tones, a secondary choice
 * outlined in the control colours, as PR3's docked approval card draws Decline.
 */
import { View } from "react-native";
import { Button } from "~/t3/components/ui/Button";

export function Action({ label, accessibilityLabel, onPress, tone = "outline", disabled = false, loading = false, fullWidth = false, testID }: {
  label: string; accessibilityLabel?: string; onPress: () => void; tone?: "primary" | "outline" | "danger"; disabled?: boolean; loading?: boolean; fullWidth?: boolean; testID?: string;
}) {
  const button = <Button label={label} accessibilityLabel={accessibilityLabel} onPress={onPress} tone={tone} disabled={disabled} loading={loading} fullWidth={fullWidth} />;
  return testID ? <View testID={testID} className={fullWidth ? "w-full" : "self-start"}>{button}</View> : button;
}
