/**
 * A to-do's sheet, over the To-dos tab: its title, when it is due (the phone's own picker, src/todos/when-field*.tsx),
 * how it repeats (the desktop's choices, lib/when.ts REPEATS), and Delete, asked first in a native action sheet.
 * A new time or repeat is set at once; a new title when the title is left or the sheet closes, however it closes.
 *
 * The sheet holds one scroll view with T3's sheet header at its top (its title and a round Done), as iOS's form sheet
 * wants (at most a header and a scroll view under it, which it lays out itself); the root isn't flattened away, so the
 * scroll view stays its only child. Below it, T3's grouped sections: the title's field, When, Repeat and Delete.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Board, TodoView } from "@/convex/todos";
import { errorText } from "@/lib/format";
import { describeSchedule, REPEAT_NAMES, REPEATS, repeatOf, type Repeat } from "@/lib/when";
import { useAsk } from "~/board/ask";
import { usePerry } from "~/perry/provider";
import { useUnsent } from "~/perry/unsent";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "~/t3/components/ui/AppText";
import { ListActionRow } from "~/t3/components/ui/ListActionRow";
import { ListRowLayout } from "~/t3/components/ui/ListRowLayout";
import { ListSection } from "~/t3/components/ui/ListSection";
import { RadioIndicator } from "~/t3/components/ui/RadioIndicator";
import { RowPressable } from "~/t3/components/ui/RowPressable";
import { SheetHeader } from "~/t3/components/ui/SheetHeader";
import { MOBILE_SHAPE } from "~/t3/lib/designTokens";
import { isPending, useTodoActions } from "~/todos/actions";
import { readCachedTodos } from "~/todos/cache";
import { findTodo } from "~/todos/list";
import { useSayTodo } from "~/todos/undo";
import { WhenField } from "~/todos/when-field";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function TodoSheet() {
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const { session, connection } = usePerry();
  const { key, serverId } = session!.server;
  const board = useOptionalQuery(api.todos.board, { key });
  // Until Perry's list comes (the tab's is in memory, so it comes at once from there), the list kept on the phone, read only.
  const [kept, setKept] = useState<Board | null | undefined>(undefined);
  useEffect(() => {
    let current = true;
    void readCachedTodos(serverId).then((saved) => { if (current) setKept(saved); });
    return () => { current = false; };
  }, [serverId]);
  const shown = board.value ?? kept ?? undefined;
  const todo = findTodo(shown, id);
  const failedRead = board.value === undefined && (board.unavailable || (connection.status !== "online" && connection.status !== "connecting"));
  return (
    <View testID="todo-sheet" collapsable={false} className="flex-1 bg-sheet-solid">
      <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ flexGrow: 1 }} contentContainerClassName="gap-6 px-4 pb-10 pt-2">
        <View className="-mx-4 -mb-3"><SheetHeader title="To-do" confirm={{ label: "Done", onPress: () => router.back() }} /></View>
        {/* Said whenever Perry's read failed, also over the copy kept on the phone. */}
        {failedRead ? <View className={todo ? "px-4" : "flex-1 items-center justify-center px-6"}><Text accessibilityRole="alert" textRole="body" className="text-center text-foreground-muted">Perry can't show this to-do right now.</Text></View> : null}
        {todo && shown ? <Editor key={todo.id} todo={todo} zone={shown.timezone} readOnly={connection.status !== "online" || board.value === undefined || isPending(todo)} />
          : board.value !== undefined ? <View className="flex-1 items-center justify-center px-6"><Text textRole="body" className="text-center text-foreground-muted">That to-do is gone.</Text></View>
            : null}
      </ScrollView>
    </View>
  );
}

function Editor({ todo, zone, readOnly }: { todo: TodoView; zone: string; readOnly: boolean }) {
  const actions = useTodoActions(zone);
  const sayTodo = useSayTodo();
  const [ask, askSheet] = useAsk();
  // Keep edits separate from the list's optimistic title, including if the write rolls back.
  const [draft, setDraft] = useState<string | null>(null);
  useUnsent(draft ?? "");
  const saving = useRef<{ title: string; request: Promise<unknown> } | null>(null);
  const [problem, setProblem] = useState("");
  const done = Boolean(todo.doneAt);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const failed = (what: string) => (cause: unknown) => {
    const message = `${what}: ${errorText(cause)}`;
    if (mounted.current) setProblem(message);
    sayTodo({ message, failed: true });
  };

  // Deleted from here: nothing left to rename as it closes.
  const deleted = useRef(false);
  const save = () => {
    const title = draft?.replace(/\s+/g, " ").trim();
    const previous = saving.current;
    if (readOnly || deleted.current || !title || title === previous?.title) return;
    if (!previous && title === todo.title) {
      if (mounted.current) setDraft(null);
      return;
    }
    // Blur and submit can both fire. Send each new edit after the previous attempt, in order.
    const rename = () => actions.rename(todo, title);
    const request = previous ? previous.request.then(rename, rename) : rename();
    saving.current = { title, request };
    if (mounted.current) setProblem("");
    void request.then(() => {
      if (saving.current?.request !== request) return;
      saving.current = null;
      if (mounted.current) setDraft((current) => current === draft ? null : current);
    }, (cause) => {
      if (saving.current?.request !== request) return;
      saving.current = null;
      failed("Couldn't rename the to-do")(cause);
    });
  };
  // A title typed and not yet left is saved as the sheet goes: Done, a swipe down or Android's back.
  const latestSave = useRef(save);
  useLayoutEffect(() => { latestSave.current = save; });
  useEffect(() => () => latestSave.current(), []);

  const current = repeatOf(todo.repeat);
  const other = todo.repeat && !current ? describeSchedule(todo.repeat) ?? todo.repeat : null;
  const flushTime = useRef<(() => number | undefined) | null>(null);
  const choose = (repeat: Repeat | null) => {
    setProblem("");
    if (repeat === current && (repeat !== null || !todo.repeat)) return;
    const dueAt = flushTime.current?.() ?? todo.dueAt;
    void actions.repeat({ ...todo, dueAt }, repeat).catch(failed("Couldn't change the repeat"));
  };
  const remove = () => ask({
    title: `Delete “${todo.title}”?`,
    message: "You can undo it for a few seconds.",
    choice: { label: "Delete", destructive: true },
    onChoose: () => { deleted.current = true; router.back(); actions.remove(todo); },
  });

  return (
    <>
      <View className="gap-2">
        {/* The title in its own grouped row, as T3's pairing form draws a field: no box of its own. */}
        <View className="overflow-hidden border-continuous bg-grouped-card" style={{ borderRadius: MOBILE_SHAPE.group.ios }}>
          <AppTextInput testID="todo-title" className={`min-h-[56px] rounded-none border-0 bg-transparent px-4 py-4 text-lg font-t3-medium ${readOnly ? "opacity-60" : ""}`} accessibilityLabel="Title" value={draft ?? todo.title} editable={!readOnly} maxLength={200} multiline={false}
            autoCapitalize="sentences" autoCorrect returnKeyType="done" submitBehavior="blurAndSubmit"
            onChangeText={(value) => { setDraft(value); setProblem(""); }} onSubmitEditing={save} onBlur={save} />
        </View>
        {todo.by === "assistant" ? (
          <View className="flex-row items-center gap-1.5 px-4">
            <SymbolView name="sparkles" size={12} tintColorClassName="accent-primary-text" type="monochrome" />
            <Text textRole="footnote" className="text-foreground-muted">Perry added this</Text>
          </View>
        ) : null}
      </View>

      <ListSection title="When">
        <WhenField dueAt={todo.dueAt} disabled={readOnly || done} flushRef={flushTime} onChange={(dueAt) => {
          if (readOnly || done || deleted.current) return;
          if (mounted.current) setProblem("");
          void actions.moveTo(todo, dueAt).catch(failed("Couldn't change the time"));
        }} />
      </ListSection>

      <ListSection title="Repeat">
        <Choice label="Doesn’t repeat" selected={!todo.repeat} disabled={readOnly || done} onPress={() => choose(null)} />
        {REPEATS.map((repeat) => <Choice key={repeat} label={REPEAT_NAMES[repeat]} selected={current === repeat} disabled={readOnly || done} onPress={() => choose(repeat)} />)}
        {other ? <Choice label={other} selected disabled onPress={() => {}} /> : null}
      </ListSection>
      {problem ? <Text accessibilityRole="alert" className="-mt-3 px-4 text-sm text-danger-foreground">{problem}</Text> : null}

      <ListSection>
        <ListActionRow icon="trash" label="Delete" tone="danger" disabled={readOnly} onPress={remove} />
      </ListSection>
      {askSheet}
    </>
  );
}

/** One of the repeat choices, ticked when it is the to-do's: a check on iPhone, a radio on Android. */
function Choice({ label, selected, disabled, onPress }: { label: string; selected: boolean; disabled: boolean; onPress: () => void }) {
  return (
    <RowPressable accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: selected, disabled }} disabled={disabled} onPress={onPress} className="bg-grouped-card">
      <ListRowLayout label={label} disabled={disabled && !selected} accessory={
        <View className="size-6 items-center justify-center">
          {Platform.OS === "android" ? <RadioIndicator selected={selected} />
            : selected ? <SymbolView name="checkmark" size={18} tintColorClassName="accent-primary-text" type="monochrome" weight="semibold" /> : null}
        </View>
      } />
    </RowPressable>
  );
}
