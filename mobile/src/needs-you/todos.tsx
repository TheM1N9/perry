/**
 * The to-do list: add and tick off, with the dashboard's reading of what is
 * typed ("call Sam 2pm", lib/when.ts) and its words (components/todos).
 * Offline it is read only: the list as last read, or a line saying it shows once Perry is back.
 */
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { TodoView } from "@/convex/todos";
import { errorText } from "@/lib/format";
import { dueLabel, readTodo } from "@/lib/when";
import { serverNow } from "~/perry/clock";
import { usePerry } from "~/perry/provider";
import { radius, space, TARGET, useColors } from "~/theme";
import { Action } from "~/board/button";
import { AppTextInput } from "~/t3/components/ui/AppText";
import { Loading, Text } from "~/ui";
import { Card, Section } from "./parts";

/** Rows go "late" or "due soon" while the screen stays open, by Perry's clock rather than this phone's (E22). */
export function useNow(intervalMs: number) {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const timer = setInterval(() => setNow(serverNow()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function QuickAdd({ offline }: { offline: boolean }) {
  const { key } = usePerry().session!.server;
  const add = useMutation(api.todos.add);
  const [text, setText] = useState("");
  const [literal, setLiteral] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const read: ReturnType<typeof readTodo> | null = text.trim() ? literal ? { title: text.trim() } : readTodo(text) : null;

  const submit = async () => {
    if (!read || saving || offline) return;
    setSaving(true);
    setError("");
    try {
      await add({ key, title: read.title, ...(read.dueAt ? { dueAt: read.dueAt } : {}), ...(read.repeat ? { repeat: read.repeat } : {}) });
      setText("");
      setLiteral(false);
    } catch (cause) {
      // What was typed stays, to try again.
      setError(`Couldn't add “${text.trim()}”: ${errorText(cause)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <View style={styles.add}>
      <AppTextInput accessibilityLabel="Add a to-do" placeholder="Add a to-do, like “call Sam 2pm”" value={text} autoCapitalize="sentences" autoCorrect editable={!saving && !offline}
        className={offline ? "border-control-border opacity-50" : "border-control-border"} returnKeyType="done" submitBehavior="blurAndSubmit" onChangeText={(value) => { setText(value); setLiteral(false); }} onSubmitEditing={() => void submit()} />
      {read ? (
        <Text variant="muted" accessibilityLiveRegion="polite">
          {read.repeatName ?? (read.dueAt ? dueLabel(read.dueAt) : literal ? "Text only" : "No time")}{read.dueAt ? ` · “${read.title}”` : ""}
        </Text>
      ) : null}
      <View style={styles.buttons}>
        <Action tone="primary" label="Add" loading={saving} disabled={!read || saving || offline} onPress={() => void submit()} />
        {read?.dueAt ? <Action label="Use text only" onPress={() => setLiteral(true)} /> : null}
      </View>
      {error ? <Text variant="error" accessibilityRole="alert">{error}</Text> : null}
    </View>
  );
}

function TodoRow({ todo, now, focused, disabled, onToggle }: { todo: TodoView; now: number; focused: boolean; disabled: boolean; onToggle: () => void }) {
  const colors = useColors();
  const done = Boolean(todo.doneAt);
  const late = !done && todo.dueAt !== undefined && todo.dueAt <= now;
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: done, disabled }} disabled={disabled} accessibilityLabel={done ? `Put back “${todo.title}”` : `Done: “${todo.title}”`} onPress={onToggle}
      style={({ pressed }) => [styles.row, disabled && { opacity: 0.5 }, { borderColor: focused ? colors.primary : "transparent", backgroundColor: pressed ? colors.muted : "transparent" }]}>
      <View style={[styles.check, { borderColor: done ? colors.primary : colors.mutedForeground, backgroundColor: done ? colors.primary : "transparent" }]}>
        {done ? <Text style={[styles.tick, { color: colors.primaryForeground }]}>✓</Text> : null}
      </View>
      <View style={styles.title}>
        <Text style={done ? { color: colors.mutedForeground, textDecorationLine: "line-through" } : undefined}>{todo.title}</Text>
        {!done && todo.dueAt !== undefined ? <Text variant={late ? "error" : "muted"}>{dueLabel(todo.dueAt, now)}{todo.repeat ? " · Repeats" : ""}</Text> : null}
      </View>
    </Pressable>
  );
}

export function Todos({ focused, offline }: { focused?: string; offline: boolean }) {
  const { key } = usePerry().session!.server;
  const board = useQuery(api.todos.board, { key });
  const now = useNow(30_000);
  const [error, setError] = useState("");
  // Ticked at once; the server's list follows (as components/todos does).
  const setDone = useMutation(api.todos.setDone).withOptimisticUpdate((store, args) => {
    const current = store.getQuery(api.todos.board, { key: args.key });
    const todo = current && [...current.open, ...current.doneToday].find((row) => row.id === args.id);
    if (!current || !todo) return;
    const open = current.open.filter((row) => row.id !== args.id);
    const doneToday = current.doneToday.filter((row) => row.id !== args.id);
    store.setQuery(api.todos.board, { key: args.key }, args.done
      ? { ...current, open, doneToday: [{ ...todo, doneAt: serverNow() }, ...doneToday] }
      : { ...current, open: [...open, { ...todo, doneAt: undefined }], doneToday });
  });
  const toggle = (todo: TodoView) => {
    if (offline) return;
    setError("");
    void setDone({ key, id: todo.id, done: !todo.doneAt }).catch((cause) => setError(errorText(cause)));
  };
  const rows = (todos: TodoView[]) => todos.map((todo) => <TodoRow key={todo.id} todo={todo} now={now} focused={todo.id === focused} disabled={offline} onToggle={() => toggle(todo)} />);
  const gone = focused && board && ![...board.open, ...board.doneToday].some((todo) => todo.id === focused);

  return (
    <Section title="To-dos">
      {gone ? <Card focused><Text>That to-do is gone.</Text></Card> : null}
      <QuickAdd offline={offline} />
      {error ? <Text variant="error" accessibilityRole="alert">{error}</Text> : null}
      {board === undefined ? offline ? <Text variant="muted">To-dos show when Perry is back.</Text> : <Loading label="Loading to-dos" />
        : board.open.length === 0 ? <Text variant="muted">Nothing to do</Text>
        : <View>{rows(board.open)}</View>}
      {board && board.doneToday.length > 0 ? <View><Text variant="muted">Ticked off today</Text>{rows(board.doneToday)}</View> : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  add: { gap: space[2] },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  row: { minHeight: TARGET, flexDirection: "row", alignItems: "center", gap: space[3], paddingVertical: space[2], paddingHorizontal: space[2], borderWidth: 2, borderRadius: radius.lg },
  check: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  tick: { fontSize: 13, lineHeight: 16 },
  title: { flex: 1 },
});
