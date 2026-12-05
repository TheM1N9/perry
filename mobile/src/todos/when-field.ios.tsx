/**
 * On an iPhone: SwiftUI's own compact date and time picker (@expo/ui), and No time to clear it. A time picked is set
 * half a second after the last turn of the wheel, not at every step.
 */
import { DatePicker, Host } from "@expo/ui/swift-ui";
import { datePickerStyle, disabled as disabledModifier } from "@expo/ui/swift-ui/modifiers";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { serverNow } from "~/perry/clock";
import { Button } from "~/t3/components/ui/Button";
import { useColors } from "~/theme";
import { firstTime, type WhenFieldProps } from "./when";

const SETTLE_MS = 500;

export function WhenField({ dueAt, disabled, onChange }: WhenFieldProps) {
  const colors = useColors();
  const [picked, setPicked] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  // Perry's list has caught up with what was picked.
  useEffect(() => { if (picked !== null && picked === dueAt) setPicked(null); }, [picked, dueAt]);

  if (dueAt === undefined && picked === null) {
    return <View className="flex-row"><Button label="Add a time" tone="secondary" disabled={disabled} onPress={() => onChange(firstTime(serverNow()))} /></View>;
  }
  const pick = (date: Date) => {
    const at = date.getTime();
    setPicked(at);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; latest.current(at); }, SETTLE_MS);
  };
  return (
    <View className="flex-row flex-wrap items-center justify-between gap-2">
      <Host matchContents seedColor={colors.primary}>
        <DatePicker selection={new Date(picked ?? dueAt!)} displayedComponents={["date", "hourAndMinute"]} onDateChange={pick}
          modifiers={[datePickerStyle("compact"), disabledModifier(disabled)]} />
      </Host>
      <Button label="No time" tone="text" size="compact" disabled={disabled} onPress={() => {
        if (timer.current) { clearTimeout(timer.current); timer.current = null; }
        setPicked(null);
        onChange(null);
      }} />
    </View>
  );
}
