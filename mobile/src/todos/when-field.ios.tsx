/**
 * On an iPhone: SwiftUI's own date and time wheels (@expo/ui), in the sheet itself, and No time to clear it. Not the
 * compact picker: the tap that closes its pop-up also lands on the row under it, which changed the repeat. A time
 * picked is set half a second after the last turn of the wheel, not at every step, or at once if the sheet closes.
 * Its parts are rows of the sheet's grouped When section (T3's ListActionRow), the wheels between them.
 */
import { DatePicker, Host } from "@expo/ui/swift-ui";
import { datePickerStyle, disabled as disabledModifier } from "@expo/ui/swift-ui/modifiers";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";
import { serverNow } from "~/perry/clock";
import { ListActionRow } from "~/t3/components/ui/ListActionRow";
import { useColors } from "~/theme";
import { firstTime, type WhenFieldProps } from "./when";

const SETTLE_MS = 500;

export function WhenField({ dueAt, disabled, onChange, flushRef }: WhenFieldProps) {
  const colors = useColors();
  const [picked, setPicked] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The time picked and not yet set, which the settle sets, or the sheet closing.
  const pending = useRef<number | null>(null);
  const latest = useRef(onChange);
  useLayoutEffect(() => { latest.current = onChange; });
  const settle = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const at = pending.current;
    pending.current = null;
    if (at !== null) latest.current(at);
    return at ?? undefined;
  }, []);
  useImperativeHandle(flushRef, () => settle, [settle]);
  useEffect(() => () => { settle(); }, [settle]);
  // Perry's list has caught up with what was picked.
  useEffect(() => { if (picked !== null && picked === dueAt) setPicked(null); }, [picked, dueAt]);

  if (dueAt === undefined && picked === null) {
    return <ListActionRow icon="alarm" label="Add a time" disabled={disabled} onPress={() => onChange(firstTime(serverNow()))} />;
  }
  const pick = (date: Date) => {
    const at = date.getTime();
    setPicked(at);
    pending.current = at;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(settle, SETTLE_MS);
  };
  return (
    <View>
      <View className="items-center py-1">
        <Host matchContents seedColor={colors.primary}>
          <DatePicker selection={new Date(picked ?? dueAt!)} displayedComponents={["date", "hourAndMinute"]} onDateChange={pick}
            modifiers={[datePickerStyle("wheel"), disabledModifier(disabled)]} />
        </Host>
      </View>
      <View className="ml-4 h-px bg-border-subtle" />
      <ListActionRow icon="xmark.circle.fill" label="No time" disabled={disabled} onPress={() => {
        if (timer.current) { clearTimeout(timer.current); timer.current = null; }
        pending.current = null;
        setPicked(null);
        onChange(null);
      }} />
    </View>
  );
}
