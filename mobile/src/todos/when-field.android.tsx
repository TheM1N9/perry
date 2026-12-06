/**
 * On Android: Material's date dialog, then its time dialog (@expo/ui), from a row that says the time; and No time to
 * clear it. The date dialog takes and gives a day as midnight UTC, so the day it opens on is the phone's day as
 * midnight UTC, and the day chosen is read in UTC.
 */
import { DatePickerDialog, TimePickerDialog } from "@expo/ui/jetpack-compose";
import { useState } from "react";
import { View } from "react-native";
import { serverNow } from "~/perry/clock";
import { Action } from "~/board/button";
import { Button } from "~/t3/components/ui/Button";
import { NativeThemeHost } from "~/t3/components/ui/NativeThemeHost.android";
import { useColors } from "~/theme";
import { readingOf } from "./quick-add";
import { firstTime, type WhenFieldProps } from "./when";

export function WhenField({ dueAt, disabled, onChange }: WhenFieldProps) {
  const colors = useColors();
  const [open, setOpen] = useState<null | { step: "date" | "time"; day: Date }>(null);
  const start = new Date(dueAt ?? firstTime(serverNow()));
  return (
    <View className="flex-row flex-wrap items-center justify-between gap-2">
      <Action label={dueAt === undefined ? "Add a time" : readingOf(dueAt, serverNow())} disabled={disabled}
        accessibilityLabel={dueAt === undefined ? "Add a time" : `When: ${readingOf(dueAt, serverNow())}, change`}
        onPress={() => setOpen({ step: "date", day: start })} />
      {dueAt !== undefined ? <Button label="No time" tone="text" size="compact" disabled={disabled} onPress={() => onChange(null)} /> : null}
      {open ? (
        <NativeThemeHost matchContents>
          {open.step === "date" ? (
            <DatePickerDialog initialDate={new Date(Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())).toISOString()} color={colors.primary} onDismissRequest={() => setOpen(null)}
              onDateSelected={(date) => {
                const day = new Date(start);
                day.setFullYear(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
                setOpen({ step: "time", day });
              }} />
          ) : (
            <TimePickerDialog initialDate={open.day.toISOString()} color={colors.primary} onDismissRequest={() => setOpen(null)}
              onDateSelected={(time) => {
                const at = new Date(open.day);
                at.setHours(time.getHours(), time.getMinutes(), 0, 0);
                setOpen(null);
                onChange(at.getTime());
              }} />
          )}
        </NativeThemeHost>
      ) : null}
    </View>
  );
}
