/**
 * In a browser, which has no native date picker in React Native Web: the time in words, read by Perry's reader as
 * "Add a to-do" reads it (src/todos/when.ts), set on return or when the field is left; empty is no time.
 * when-field.ios.tsx and when-field.android.tsx use the phone's own pickers. It is a field in the sheet's grouped When
 * section, drawn as T3's pairing form draws its fields: no box of its own, in the section's row.
 */
import { useState } from "react";
import { View } from "react-native";
import { serverNow } from "~/perry/clock";
import { AppText as Text, AppTextInput } from "~/t3/components/ui/AppText";
import { readingOf } from "./quick-add";
import { readWhen, type WhenFieldProps } from "./when";

export function WhenField({ dueAt, disabled, onChange }: WhenFieldProps) {
  const shown = dueAt === undefined ? "" : readingOf(dueAt, serverNow());
  const [words, setWords] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const typed = words ?? shown;
  const reading = words?.trim() ? readWhen(words, serverNow()) : null;
  const set = () => {
    if (words === null) return;
    const said = words.trim();
    if (!said) { if (dueAt !== undefined) onChange(null); setWords(null); return; }
    const at = readWhen(said, serverNow());
    if (at === null) { setProblem("Perry can't read that as a time. Try “tomorrow 9am”."); return; }
    setProblem("");
    setWords(null);
    if (at !== dueAt) onChange(at);
  };
  return (
    <View className="gap-1 pb-1">
      <AppTextInput testID="todo-when" className="min-h-[52px] rounded-none border-0 bg-transparent px-4 py-3.5 text-base" accessibilityLabel="When" placeholder="No time: “tomorrow 9am”" value={typed} editable={!disabled}
        autoCapitalize="none" autoCorrect={false} returnKeyType="done" submitBehavior="blurAndSubmit"
        onChangeText={(value) => { setWords(value); setProblem(""); }} onSubmitEditing={set} onBlur={set} />
      {problem ? <Text accessibilityRole="alert" className="px-4 pb-2 text-sm text-danger-foreground">{problem}</Text>
        : words !== null && reading !== null ? <Text accessibilityLiveRegion="polite" className="px-4 pb-2 text-xs text-foreground-muted">{readingOf(reading, serverNow())}</Text> : null}
    </View>
  );
}
