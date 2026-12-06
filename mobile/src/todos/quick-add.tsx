/**
 * "Add a to-do": typed the way it would be said, with Perry's reading of it under the field before it is added
 * ("Today, 2:00 PM · “call Sam”"), by the desktop's own reader (lib/when.ts), on Perry's clock. Added on return or
 * the button; it shows on the list at once, and what was typed comes back if Perry refuses it.
 */
import { useRef, useState } from "react";
import { View } from "react-native";
import { errorText } from "@/lib/format";
import { readTodo } from "@/lib/when";
import { serverNow } from "~/perry/clock";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "~/t3/components/ui/AppText";
import { cn } from "~/t3/lib/cn";
import { Action } from "~/board/button";
import { Button } from "~/t3/components/ui/Button";
import { useTodoActions } from "./actions";
import { endOfDay } from "./list";

type Draft = { text: string; literal: boolean };

/** "Today, 2:00 PM", "Tomorrow, 9:00 AM", "Wed, 3:30 PM", "Oct 4, 9:00 AM". */
export function readingOf(dueAt: number, now: number): string {
  const due = new Date(dueAt);
  const clock = due.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const days = Math.round((endOfDay(dueAt) - endOfDay(now)) / 86_400_000);
  const day = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days > 1 && days < 7
    ? due.toLocaleDateString(undefined, { weekday: "short" })
    : due.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${day}, ${clock}`;
}

/** `zone`: Perry's timezone, for a repeat said with it (src/todos/actions.ts). */
export function QuickAdd({ disabled, zone }: { disabled: boolean; zone: string | undefined }) {
  const actions = useTodoActions(zone);
  const [draft, setDraft] = useState<Draft>({ text: "", literal: false });
  const [error, setError] = useState("");
  const flight = useRef(false);
  const text = draft.text.trim();
  const read = text ? draft.literal ? { title: text } : readTodo(draft.text, new Date(serverNow())) : null;

  const submit = async () => {
    if (!read || flight.current || disabled) return;
    flight.current = true;
    const submitted = draft;
    setError("");
    setDraft({ text: "", literal: false });
    try {
      await actions.add(read);
    } catch (cause) {
      // What was typed comes back to try again, unless something new has been typed since.
      setDraft((current) => current.text.trim() ? current : submitted);
      setError(`Couldn't add “${submitted.text.trim()}”: ${errorText(cause)}`);
    } finally {
      flight.current = false;
    }
  };

  return (
    <View className="gap-1.5">
      <View className="flex-row items-center gap-2">
        <AppTextInput testID="todo-add" className={cn("flex-1 border-control-border", disabled && "opacity-40")} accessibilityLabel="Add a to-do" placeholder="Add a to-do: “call Sam 2pm”"
          value={draft.text} editable={!disabled} autoCapitalize="sentences" autoCorrect returnKeyType="done" submitBehavior="submit"
          onChangeText={(value) => { setDraft({ text: value, literal: false }); setError(""); }} onSubmitEditing={() => void submit()} />
        <View><Action label="Add" accessibilityLabel="Add to-do" disabled={!read || disabled} onPress={() => void submit()} /></View>
      </View>
      <View accessibilityLiveRegion="polite" className="min-h-5 flex-row flex-wrap items-center gap-x-1.5 gap-y-1 px-1">
        {read ? (
          <>
            {read.dueAt !== undefined || read.repeatName ? (
              <View className="flex-row items-center gap-1 rounded-full bg-subtle px-2 py-0.5">
                <SymbolView name={read.repeatName ? "repeat" : "alarm"} size={12} tintColorClassName="accent-icon" type="monochrome" />
                <Text testID="todo-reading" className="font-t3-medium text-xs text-foreground">{read.repeatName ?? readingOf(read.dueAt!, serverNow())}</Text>
              </View>
            ) : <Text className="text-xs text-foreground-muted">{draft.literal ? "Text only" : "No time"}</Text>}
            {read.dueAt !== undefined ? <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">· “{read.title}”</Text> : null}
            {read.dueAt !== undefined ? <Button label="Use text only" tone="text" size="compact" onPress={() => setDraft((now) => ({ ...now, literal: true }))} /> : null}
          </>
        ) : null}
      </View>
      {error ? <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">{error}</Text> : null}
    </View>
  );
}
