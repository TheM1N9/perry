/**
 * The to-do list's parts, in the Board's grouped-list look (src/board/rows.tsx): a section's header with its count,
 * then its rows on one grouped surface; and the streak, as the desktop's StreakBadge shows it. What a row says follows
 * the desktop's rows (components/todos/todos.tsx): its title, its time in Perry's words (red when late, amber within
 * the hour), how it repeats, and a sparkle when Perry added it.
 *
 * A row's circle ticks it off: it fills in 150 ms, then the row moves to Done today. Swiped right it moves to
 * tomorrow, left it is deleted; a screen reader gets the same three as actions. A tap anywhere else opens its sheet.
 */
import { memo, useEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from "react";
import { View, type AccessibilityActionEvent } from "react-native";
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import type { TodoView } from "@/convex/todos";
import { dueLabel, repeatLabel } from "@/lib/when";
import { FADE_IN, haptic } from "~/board/motion";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { cn } from "~/t3/lib/cn";
import { MOBILE_SHAPE } from "~/t3/lib/designTokens";
import { isPending } from "./actions";
import { RowButton, TodoSwipe } from "./swipe";

/** A section: its name and count, then its rows on one grouped surface. */
export function Section({ id, title, count, children }: { id: string; title: string; count: number; children: ReactNode }) {
  return (
    <View testID={`todos-${id}`} className="gap-2">
      <View accessible accessibilityRole="header" accessibilityLabel={`${title}, ${count}`} className="flex-row items-center gap-2 px-2 android:px-4">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">{title}</Text>
        <Text textRole="footnote" className="tabular-nums text-foreground-tertiary">{count}</Text>
      </View>
      <View className="overflow-hidden border-continuous bg-grouped-card" style={{ borderRadius: MOBILE_SHAPE.group.ios }}>{children}</View>
    </View>
  );
}

/**
 * Days in a row with something done, in the header; none shows nothing. `bare` leaves off its own pill, where the
 * header already puts it in one (iOS's).
 */
export function Streak({ days, bare = false }: { days: number; bare?: boolean }) {
  if (!days) return null;
  return (
    <View testID="todo-streak" accessible accessibilityLabel={`${days} ${days === 1 ? "day" : "days"} in a row with something done`}
      className={cn("flex-row items-center gap-1", !bare && "rounded-full bg-warning px-2.5 py-1")}>
      <SymbolView name="flame.fill" size={13} tintColorClassName="accent-warning-foreground" type="monochrome" />
      <Text className="font-t3-semibold text-xs tabular-nums text-warning-foreground">{days} {days === 1 ? "day" : "days"}</Text>
    </View>
  );
}

export type RowActions = { done: (todo: TodoView) => void; undone: (todo: TodoView) => void; tomorrow: (todo: TodoView) => void; remove: (todo: TodoView) => void; open: (todo: TodoView) => void };

/** One row's place in a section: it takes its place at once and fades in, as the Board's rows do (src/board/motion.tsx). */
export const TodoRow = memo(function TodoRow({ todo, now, first, readOnly, offline, highlighted, measureRef, actions }: {
  todo: TodoView; now: number; first: boolean; readOnly: boolean; offline: boolean; highlighted: boolean;
  measureRef?: Ref<ComponentRef<typeof View>>; actions: RowActions;
}) {
  const done = Boolean(todo.doneAt);
  const pending = isPending(todo);
  const locked = readOnly || pending;
  const late = !done && todo.dueAt !== undefined && todo.dueAt <= now;
  const soon = !done && todo.dueAt !== undefined && !late && todo.dueAt - now < 3_600_000;
  const when = !done && todo.dueAt !== undefined ? dueLabel(todo.dueAt, now) : undefined;
  const repeats = todo.repeat ? repeatLabel(todo.repeat) : undefined;

  // Ticked: the circle fills first, then the row moves. A row that goes before the fill ends still sends its tick.
  const [ticking, setTicking] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ticked = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    ticked.current?.();
  }, []);
  const tick = () => {
    if (locked || ticking) return;
    if (done) { actions.undone(todo); return; }
    setTicking(true);
    haptic.success();
    ticked.current = () => { ticked.current = null; actions.done(todo); };
    timer.current = setTimeout(() => { timer.current = null; setTicking(false); ticked.current?.(); }, 150);
  };

  const spoken = [todo.title, late && when ? `late, was due ${when}` : when, repeats ? `repeats ${repeats.toLowerCase()}` : undefined, todo.by === "assistant" ? "Perry added this" : undefined].filter(Boolean).join(", ");
  const accessibilityActions = locked ? [] : [
    { name: "tick", label: done ? "Put back" : "Done" },
    ...(done ? [] : [{ name: "tomorrow", label: "Tomorrow" }]),
    { name: "delete", label: "Delete" },
  ];
  const onAccessibilityAction = ({ nativeEvent }: AccessibilityActionEvent) => {
    if (locked) return;
    if (nativeEvent.actionName === "tick") tick();
    else if (nativeEvent.actionName === "tomorrow") actions.tomorrow(todo);
    else if (nativeEvent.actionName === "delete") actions.remove(todo);
  };

  return (
    <Animated.View entering={FADE_IN}>
      {/* T3's hairline, inset past the tick, over the row's own colour so a swipe doesn't show through it. */}
      {first ? null : <View className="bg-grouped-card"><View className="ml-[49px] h-px bg-border-subtle" /></View>}
      <TodoSwipe enabled={!locked}
        left={done ? undefined : { label: "Tomorrow", icon: "calendar.badge.clock", tone: "primary", onCommit: () => actions.tomorrow(todo) }}
        right={{ label: "Delete", icon: "trash", tone: "danger", onCommit: () => actions.remove(todo) }}>
        <View ref={measureRef} collapsable={false} testID="todo-row" className={cn("min-h-14 flex-row items-center bg-grouped-card", highlighted && "bg-update")}>
          {/* Offline it can't be changed, and looks it, as the Board's rows do (src/board/rows.tsx). */}
          <View className={cn("min-w-0 flex-1 flex-row items-center", offline && "opacity-60")}>
            <Check done={done || ticking} disabled={locked} title={todo.title} onPress={tick} />
            <RowButton accessibilityRole="button" accessibilityLabel={spoken} accessibilityHint={locked ? undefined : "Opens it to edit"}
              accessibilityActions={accessibilityActions} onAccessibilityAction={onAccessibilityAction}
              disabled={locked} onPress={() => actions.open(todo)}
              className="min-w-0 flex-1 flex-row items-center gap-2 py-3 pr-4 active:bg-row-hover">
              <View className="min-w-0 flex-1 gap-0.5">
                <Text numberOfLines={2} className={cn("text-base", done ? "text-foreground-muted line-through" : "text-foreground")}>{todo.title}</Text>
                {when || repeats ? (
                  <View className="flex-row items-center gap-1.5">
                    {when ? <Text className={cn("text-sm tabular-nums", late ? "font-t3-semibold text-danger-foreground" : soon ? "font-t3-medium text-warning-foreground" : "text-foreground-muted")}>{when}</Text> : null}
                    {repeats ? (
                      <View className="flex-row items-center gap-1">
                        <SymbolView name="repeat" size={12} tintColorClassName="accent-icon-muted" type="monochrome" />
                        <Text className="text-sm text-foreground-muted">{repeats}</Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>
              {todo.by === "assistant" ? <SymbolView name="sparkles" size={14} tintColorClassName="accent-primary-text" type="monochrome" /> : null}
            </RowButton>
          </View>
        </View>
      </TodoSwipe>
    </Animated.View>
  );
});

/** The round tick: it fills in 150 ms; with Reduce Motion it only fades. */
function Check({ done, disabled, title, onPress }: { done: boolean; disabled: boolean; title: string; onPress: () => void }) {
  const reduce = useReducedMotion();
  const fill = useSharedValue(done ? 1 : 0);
  useEffect(() => {
    fill.set(withTiming(done ? 1 : 0, { duration: 150, easing: Easing.out(Easing.quad), reduceMotion: ReduceMotion.Never }));
  }, [done, fill]);
  const style = useAnimatedStyle(() => ({ opacity: fill.value, transform: [{ scale: reduce ? 1 : 0.4 + fill.value * 0.6 }] }));
  return (
    <RowButton accessibilityRole="checkbox" accessibilityState={{ checked: done, disabled }} accessibilityLabel={done ? `Put back “${title}”` : `Done: “${title}”`}
      disabled={disabled} onPress={onPress} hitSlop={4} className="h-14 w-14 items-center justify-center">
      <View className={cn("h-[22px] w-[22px] items-center justify-center rounded-full border-[1.5px]", done ? "border-primary" : "border-icon-muted")}>
        <Animated.View className="absolute h-[22px] w-[22px] items-center justify-center rounded-full bg-primary" style={style}>
          <SymbolView name="checkmark" size={12} weight="bold" tintColorClassName="accent-primary-foreground" type="monochrome" />
        </Animated.View>
      </View>
    </RowButton>
  );
}
