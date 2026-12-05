/**
 * The To-dos tab: your own to-do list, the one the desktop pet keeps on screen (components/dashboard/screens/todos.tsx).
 * "Add a to-do" at the top, then Today (late first), Later and Done today (src/todos/list.ts), and the streak in the
 * header. Rows tick off, swipe to Tomorrow or Delete with Undo, and open their sheet to edit (todo/[id].tsx).
 *
 * It paints at once from the list kept on the phone, with a thin line while it updates, and offline shows that copy
 * read only. Its read runs only while the tab is in focus. A to-do's notification opens it on that to-do
 * (`/todos?todo=<id>`), which lights up for a moment.
 */
import { router, Stack, useIsFocused, useLocalSearchParams } from "expo-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { LayoutAnimationConfig } from "react-native-reanimated";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Board, TodoView } from "@/convex/todos";
import { serverNow } from "~/perry/clock";
import { usePerry } from "~/perry/provider";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { EmptyState } from "~/t3/components/ui/EmptyState";
import { useTodoActions } from "~/todos/actions";
import { readCachedTodos, writeCachedTodos } from "~/todos/cache";
import { findTodo, sectionsOf } from "~/todos/list";
import { QuickAdd } from "~/todos/quick-add";
import { Section, Streak, TodoRow, type RowActions } from "~/todos/rows";
import { closeOpenRow } from "~/todos/swipe";
import { sayTodo, TodoUndoNotice } from "~/todos/undo";
import { useColors } from "~/theme";
import { ConnectionBanner } from "~/ui";
import { ProgressLine } from "~/ui/progress-line";
import { useSteady } from "~/ui/steady";

export { ScreenError as ErrorBoundary } from "~/ui";

/** The kept copy is written this long after the list last changed. */
const KEEP_AFTER_MS = 3000;
/** How long a to-do opened from a notification stays lit. */
const LIT_MS = 2400;
/** How long a to-do named by a notification may take to show before it is called gone. */
const GONE_AFTER_MS = 3000;
/** Rows turn late, or due within the hour, while the screen stays open: on Perry's clock, this often. */
const CLOCK_MS = 30_000;

export default function Todos() {
  const { session, connection } = usePerry();
  const { key, serverId } = session!.server;
  const colors = useColors();
  const focused = useIsFocused();
  const params = useLocalSearchParams<{ todo?: string }>();
  const board = useOptionalQuery(api.todos.board, focused ? { key } : "skip");
  const offline = connection.status !== "online";

  // The last list seen this launch, then the kept copy from an earlier one.
  const live = board.value ?? null;
  const [last, setLast] = useState<Board | null>(null);
  useEffect(() => { if (live) setLast(live); }, [live]);
  const [kept, setKept] = useState<Board | null>(null);
  useEffect(() => {
    let current = true;
    void readCachedTodos(serverId).then((saved) => { if (current) setKept(saved); });
    return () => { current = false; };
  }, [serverId]);
  const keptJson = live ? JSON.stringify(live) : null;
  useEffect(() => {
    if (!keptJson) return;
    const timer = setTimeout(() => writeCachedTodos(serverId, JSON.parse(keptJson) as Board), KEEP_AFTER_MS);
    return () => clearTimeout(timer);
  }, [serverId, keptJson]);
  const shown = live ?? last ?? kept;
  const readOnly = offline || !live;
  // A read Perry couldn't answer ends the wait and says so, rather than updating for ever.
  const failed = board.unavailable && !live && !offline;
  const updating = focused && !live && !offline && !failed;
  const lining = useSteady(updating && shown !== null);
  const checking = useSteady(updating && shown === null);

  const now = useClock(focused);
  const sections = useMemo(() => shown ? sectionsOf(shown, now) : null, [shown, now]);

  // Row actions keep one identity, so a row re-renders only when what it shows changes.
  const actions = useTodoActions(shown?.timezone);
  const latest = useRef(actions);
  useLayoutEffect(() => { latest.current = actions; });
  const [rowActions] = useState<RowActions>(() => ({
    done: (todo) => latest.current.done(todo),
    undone: (todo) => latest.current.undone(todo),
    tomorrow: (todo) => latest.current.tomorrow(todo),
    remove: (todo) => latest.current.remove(todo),
    open: (todo) => router.push({ pathname: "/todo/[id]", params: { id: todo.id } }),
  }));

  // A notification's to-do: lit for a moment once the list has it, then the address forgets it.
  const [lit, setLit] = useState<string | null>(null);
  useEffect(() => {
    if (!params.todo || !live) return;
    const found = findTodo(live, params.todo);
    if (found) {
      setLit(found.id);
      router.setParams({ todo: undefined });
      return;
    }
    // The list just back in focus may be a moment behind: gone only if it still isn't there once Perry has answered.
    const timer = setTimeout(() => {
      sayTodo({ message: "That to-do is gone." });
      router.setParams({ todo: undefined });
    }, GONE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [params.todo, live]);
  useEffect(() => {
    if (!lit) return;
    const timer = setTimeout(() => setLit(null), LIT_MS);
    return () => clearTimeout(timer);
  }, [lit]);

  const row = (todo: TodoView, index: number) => (
    <TodoRow key={todo.id} todo={todo} now={now} first={index === 0} readOnly={readOnly} offline={offline} highlighted={todo.id === lit} actions={rowActions} />
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{ headerRight: shown?.streak ? () => <Streak days={shown.streak} bare={Platform.OS === "ios"} /> : undefined }} />
      {lining ? <ProgressLine label="Updating your to-dos" /> : <View style={{ height: 2 }} />}
      <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets onScrollBeginDrag={closeOpenRow}
        contentContainerClassName="w-full max-w-[640px] self-center gap-5 px-4 pb-28 pt-3">
        <ConnectionBanner />
        {offline && shown ? <Text className="px-2 text-sm text-foreground-muted">Can't reach Perry. This is your list as last seen, and nothing can be changed until Perry is back.</Text> : null}
        {failed ? <Text accessibilityRole="alert" className="px-2 text-sm text-foreground-muted">Perry can't show your to-dos right now{shown ? ". This is your list as last seen." : "."}</Text> : null}
        <QuickAdd disabled={readOnly} zone={shown?.timezone} />
        {!sections ? checking ? <Text accessibilityLiveRegion="polite" className="px-2 text-sm text-foreground-muted">Loading your to-dos…</Text> : null : (
          // Rows there at first paint just show; a row that moves, or comes, fades in where it lands, as the Board's do.
          <LayoutAnimationConfig skipEntering>
            {sections.today.length ? <Section id="today" title="Today" count={sections.today.length}>{sections.today.map(row)}</Section> : null}
            {sections.later.length ? <Section id="later" title="Later" count={sections.later.length}>{sections.later.map(row)}</Section> : null}
            {!sections.today.length && !sections.later.length ? <View className="py-4"><EmptyState variant="plain" title="Nothing to do" detail="Add one above, or ask Perry in a chat." /></View> : null}
            {sections.done.length ? <Section id="done" title="Done today" count={sections.done.length}>{sections.done.map(row)}</Section> : null}
          </LayoutAnimationConfig>
        )}
      </ScrollView>
      <TodoUndoNotice />
    </View>
  );
}

/** Perry's time now, every 30 seconds while the tab is in focus, and at once when it comes back into focus. */
function useClock(focused: boolean): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (!focused) return;
    setNow(serverNow());
    const timer = setInterval(() => setNow(serverNow()), CLOCK_MS);
    return () => clearInterval(timer);
  }, [focused]);
  return now;
}
