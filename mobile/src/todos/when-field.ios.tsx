/**
 * On an iPhone: SwiftUI's own date and time wheels (@expo/ui), in the sheet itself, and No time to clear it. Not the
 * compact picker: the tap that closes its pop-up also lands on the row under it, which changed the repeat. A time
 * picked is set half a second after the last turn of the wheel, not at every step, or at once if the sheet closes.
 */
import { DatePicker, Host } from "@expo/ui/swift-ui";
import { datePickerStyle, disabled as disabledModifier } from "@expo/ui/swift-ui/modifiers";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";
import { serverNow } from "~/perry/clock";
import { Action } from "~/board/button";
import { Button } from "~/t3/components/ui/Button";
import { useColors } from "~/theme";
import { firstTime, type WhenFieldProps } from "./when";

const SETTLE_MS = 500;

export function WhenField({ dueAt, disabled, onChange }: WhenFieldProps) {
  const colors = useColors();
  const [picked, setPicked] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The time picked and not yet set, which the settle sets, or the sheet closing.
  const pending = useRef<number | null>(null);
  const latest = useRef(onChange);
  useLayoutEffect(() => { latest.current = onChange; });
  const settle = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const at = pending.current;
    pending.current = null;
    if (at !== null) latest.current(at);
  };
  useEffect(() => settle, []);
  // Perry's list has caught up with what was picked.
  useEffect(() => { if (picked !== null && picked === dueAt) setPicked(null); }, [picked, dueAt]);

  if (dueAt === undefined && picked === null) {
    return <View className="flex-row"><Action label="Add a time" disabled={disabled} onPress={() => onChange(firstTime(serverNow()))} /></View>;
  }
  const pick = (date: Date) => {
    const at = date.getTime();
    setPicked(at);
    pending.current = at;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(settle, SETTLE_MS);
  };
  return (
    <View className="items-center gap-1">
      <Host matchContents seedColor={colors.primary}>
        <DatePicker selection={new Date(picked ?? dueAt!)} displayedComponents={["date", "hourAndMinute"]} onDateChange={pick}
          modifiers={[datePickerStyle("wheel"), disabledModifier(disabled)]} />
      </Host>
      <View className="flex-row justify-center">
        <Button label="No time" tone="text" size="compact" disabled={disabled} onPress={() => {
          if (timer.current) { clearTimeout(timer.current); timer.current = null; }
          pending.current = null;
          setPicked(null);
          onChange(null);
        }} />
      </View>
    </View>
  );
}
