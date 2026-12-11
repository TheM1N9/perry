/**
 * "Add a to-do": typed the way it would be said, with Perry's reading of it under the field before it is added
 * ("Today, 2:00 PM · “call Sam”"), by the desktop's own reader (lib/when.ts), on Perry's clock. Added on return or
 * the button; it shows on the list at once, and what was typed comes back if Perry refuses it. It is drawn as T3's
 * composer is (src/t3/components/ComposerSurface.tsx): one rounded field with its round send button inside.
 */
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { errorText } from "@/lib/format";
import { readTodo } from "@/lib/when";
import { keepDraft, readDraft } from "~/chats/drafts";
import { serverNow } from "~/perry/clock";
import { usePerry } from "~/perry/provider";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "~/t3/components/ui/AppText";
import { cn } from "~/t3/lib/cn";
import { Button } from "~/t3/components/ui/Button";
import { haptic } from "~/ui/haptic";
import { useTodoActions } from "./actions";
import { endOfDay } from "./list";

type Draft = { text: string; literal: boolean };
/** Kept on the phone beside the chats' own drafts, so it outlives the app's restart into an update. */
const KEPT = "to-do";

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
  const { serverId } = usePerry().session!.server;
  const [draft, setDraft] = useState<Draft>(() => {
    const kept = readDraft(serverId, KEPT);
    return { text: kept.text, literal: kept.literal ?? false };
  });
  useEffect(() => keepDraft(serverId, KEPT, { text: draft.text, files: [], literal: draft.literal }), [serverId, draft]);
  const [error, setError] = useState("");
  const flight = useRef(false);
  const text = draft.text.trim();
  const read = text ? draft.literal ? { title: text } : readTodo(draft.text, new Date(serverNow())) : null;

  const submit = async () => {
    if (!read || flight.current || disabled) return;
    flight.current = true;
    haptic.light();
    const submitted = draft;
    setError("");
    setDraft({ text: "", literal: false });
    try {
      await actions.add(read);
    } catch (cause) {
      // What was typed comes back to try again, unless something new has been typed since.
      setDraft((current) => current.text.trim() ? current : submitted);
      haptic.error();
      setError(`Couldn't add “${submitted.text.trim()}”: ${errorText(cause)}`);
    } finally {
      flight.current = false;
    }
  };

  return (
    <View className="gap-1.5">
      <View className={cn("min-h-[52px] flex-row items-center gap-2.5 rounded-[26px] border border-composer-border bg-composer-surface pl-4 pr-1.5", disabled && "opacity-50")}>
        <SymbolView name="plus" size={18} tintColorClassName="accent-icon-muted" type="monochrome" weight="semibold" />
        <AppTextInput testID="todo-add" className="min-h-[50px] flex-1 self-stretch rounded-none border-0 bg-transparent p-0 text-base" accessibilityLabel="Add a to-do" placeholder="Add a to-do: “call Sam 2pm”"
          value={draft.text} editable={!disabled} autoCapitalize="sentences" autoCorrect returnKeyType="done" submitBehavior="submit"
          onChangeText={(value) => { setDraft({ text: value, literal: false }); setError(""); }} onSubmitEditing={() => void submit()} />
        <Pressable accessibilityRole="button" accessibilityLabel="Add to-do" accessibilityState={{ disabled: !read || disabled }} disabled={!read || disabled} onPress={() => void submit()}
          hitSlop={4} className={cn("size-10 items-center justify-center rounded-full active:opacity-70", !read || disabled ? "bg-subtle-strong" : "bg-primary")}>
          <SymbolView name="arrow.up" size={17} weight="bold" type="monochrome" tintColorClassName={!read || disabled ? "accent-icon-subtle" : "accent-primary-foreground"} />
        </Pressable>
      </View>
      <View accessibilityLiveRegion="polite" className="min-h-5 flex-row flex-wrap items-center gap-x-1.5 gap-y-1 px-3">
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
      {error ? <Text accessibilityRole="alert" className="px-3 text-sm text-danger-foreground">{error}</Text> : null}
    </View>
  );
}
