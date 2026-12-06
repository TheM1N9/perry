// From T3 Code's apps/mobile/src/features/home/thread-swipe-actions.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: lifted pieces only, for a to-do's row: an action on each side (T3's rows have theirs on the right),
// one action a side with no Delete fallback, menus or row activation; T3's spring, full-swipe mark, action circle that
// stretches under the finger, and its light haptic as the full swipe arms; the stock swipeable's opening on release
// read as the full swipe, as PR4's port does, and done once the finger's touch has ended; one row open at a time, as
// PR4's list keeps it (src/t3/features/home/HomeScreen.tsx), closed by a scroll or a tap on another row too; the press
// that ends a drag kept from opening or ticking the row (RowButton, and on the web the click swallowed too); and on a
// one-line row the actions show their circle only.
// Screen readers get the same actions from the row itself (src/todos/rows.tsx).
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Platform, Pressable, View, type GestureResponderEvent, type PressableProps } from "react-native";
import ReanimatedSwipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, { Extrapolation, interpolate, runOnJS, useAnimatedReaction, useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import { haptic } from "~/board/motion";
import { SymbolView, type AppSymbolName } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";

const ACTION_WIDTH = 72;
const CIRCLE = 36;
// Under this a row has room for the circle but not its label beneath it.
const LABELLED_HEIGHT = 60;
// A press this soon after a drag ends is the drag's own lift; a drag "under way" longer than this has lost its end.
const AFTER_DRAG_MS = 400;
const STUCK_DRAG_MS = 10_000;
// A full swipe's action waits this long, for the touch that made it to end first. The row it removes was holding that
// touch (a press on it, which iPhone doesn't always take back as the swipe starts): removed while it still did, the
// phone's next tap went nowhere, as Undo did.
const COMMIT_AFTER_MS = 120;

/** The row swiped open, if any: one at a time, replaced as another opens, let go as it closes or goes. */
let open: { close(): void } | null = null;
/** Closes the row swiped open, as the list scrolls. */
export function closeOpenRow() {
  open?.close();
}

/** Whether a press now is the end of a swipe, or only closes another row left open; `() => false` off a swiping row. */
const Swiped = createContext<() => boolean>(() => false);

/** A button on a swiping row: the press that ends a swipe of the row isn't a tap on it. */
export function RowButton({ onPress, ...props }: PressableProps & { onPress: (event: GestureResponderEvent) => void }) {
  const swiped = useContext(Swiped);
  return <Pressable {...props} onPress={(event) => { if (!swiped()) onPress(event); }} />;
}

const SPRING = { damping: 26, mass: 0.7, overshootClamping: true, stiffness: 330 };

export type SwipeAction = {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly tone: "primary" | "danger";
  readonly onCommit: () => void;
};

type Side = "left" | "right";

/** The web's element under a row, which takes DOM listeners (react-native-web hands it over as the ref). */
type WebClickEvent = { stopPropagation(): void; preventDefault(): void };
type WebClickTarget = {
  addEventListener?: (type: "click", listener: (event: WebClickEvent) => void, capture: boolean) => void;
  removeEventListener?: (type: "click", listener: (event: WebClickEvent) => void, capture: boolean) => void;
};

/**
 * A row that swipes: right for `left`'s action (revealed on the left), left for `right`'s. A short swipe opens the
 * action's button; a long one, past the mark where it buzzes, does it on release.
 */
export function TodoSwipe({ left, right, enabled, children }: { left?: SwipeAction; right?: SwipeAction; enabled: boolean; children: ReactNode }) {
  const swipeable = useRef<SwipeableMethods | null>(null);
  const [width, setWidth] = useState(360);
  const [height, setHeight] = useState(LABELLED_HEIGHT);
  const threshold = Math.max(ACTION_WIDTH + 44, width * 0.58);
  // The side whose full-swipe mark the drag is past, as last crossed: the stock swipeable has no release hook, so its
  // opening on release reads this.
  const armed = useRef<Side | null>(null);
  // When a drag last started or ended, for the press that ends it. Only a drag: the stock swipeable also says "will
  // close" and "closed" for a plain tap and for close(), and the tap must still open the row.
  const draggedAt = useRef(0);
  const dragging = useRef(false);
  const actions = useRef({ left, right, enabled });
  useLayoutEffect(() => { actions.current = { left, right, enabled }; });
  // This row, as the one open.
  const [me] = useState(() => ({ close: () => swipeable.current?.close() }));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const due = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!enabled) {
      armed.current = null;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      due.current = null;
      swipeable.current?.close();
    }
  }, [enabled]);
  // Going with an action still to do, or open: the action is done now, and the slot let go.
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    due.current?.();
    if (open === me) open = null;
  }, [me]);

  const onArmed = useCallback((side: Side, on: boolean) => {
    if (on && actions.current.enabled) {
      armed.current = side;
      haptic.light();
    } else if (armed.current === side) armed.current = null;
  }, []);
  const commit = useCallback((side: Side) => {
    armed.current = null;
    swipeable.current?.close();
    if (actions.current.enabled) actions.current[side]?.onCommit();
  }, []);
  const commitLater = useCallback((side: Side) => {
    armed.current = null;
    if (timer.current) clearTimeout(timer.current);
    due.current = () => { due.current = null; commit(side); };
    timer.current = setTimeout(() => { timer.current = null; due.current?.(); }, COMMIT_AFTER_MS);
  }, [commit]);
  const started = useCallback(() => {
    dragging.current = true;
    draggedAt.current = Date.now();
    if (open && open !== me) open.close();
  }, [me]);
  const released = useCallback(() => {
    if (dragging.current) draggedAt.current = Date.now();
    dragging.current = false;
  }, []);
  const onWillOpen = useCallback(() => {
    released();
    if (!actions.current.enabled) {
      me.close();
      return;
    }
    if (armed.current) commitLater(armed.current);
    else {
      if (open && open !== me) open.close();
      open = me;
    }
  }, [commitLater, released, me]);
  const onClose = useCallback(() => {
    armed.current = null;
    if (open === me) open = null;
  }, [me]);
  const swiped = useCallback(() => {
    // A tap on this row while another is open only closes that one.
    if (open && open !== me) {
      open.close();
      return true;
    }
    const since = Date.now() - draggedAt.current;
    return dragging.current ? since < STUCK_DRAG_MS : since < AFTER_DRAG_MS;
  }, [me]);

  // On the web a drag ends in a click on the row under the pointer; that click is the swipe's, not a tap.
  const clickTarget = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    const node = clickTarget.current as unknown as WebClickTarget | null;
    if (Platform.OS !== "web" || !node?.addEventListener) return;
    const swallow = (event: WebClickEvent) => {
      if (swiped()) {
        event.stopPropagation();
        event.preventDefault();
      }
    };
    node.addEventListener("click", swallow, true);
    return () => node.removeEventListener?.("click", swallow, true);
  }, [swiped]);

  return (
    <View ref={clickTarget} onLayout={(event) => {
      setWidth(event.nativeEvent.layout.width);
      setHeight(event.nativeEvent.layout.height);
    }}>
      <ReanimatedSwipeable
        ref={swipeable}
        enabled={enabled}
        animationOptions={SPRING}
        friction={1}
        overshootFriction={1}
        overshootLeft={Boolean(left)}
        overshootRight={Boolean(right)}
        leftThreshold={ACTION_WIDTH * 0.42}
        rightThreshold={ACTION_WIDTH * 0.42}
        dragOffsetFromLeft={8}
        dragOffsetFromRight={-8}
        onSwipeableOpenStartDrag={started}
        onSwipeableCloseStartDrag={started}
        onSwipeableWillClose={released}
        onSwipeableWillOpen={onWillOpen}
        onSwipeableClose={onClose}
        renderLeftActions={enabled && left ? (_progress, translation) => (
          <Panel side="left" action={left} labelled={height >= LABELLED_HEIGHT} translation={translation} threshold={threshold} onArmed={onArmed} onPress={() => commit("left")} />
        ) : undefined}
        renderRightActions={enabled && right ? (_progress, translation) => (
          <Panel side="right" action={right} labelled={height >= LABELLED_HEIGHT} translation={translation} threshold={threshold} onArmed={onArmed} onPress={() => commit("right")} />
        ) : undefined}
      >
        <Swiped value={swiped}>{children}</Swiped>
      </ReanimatedSwipeable>
    </View>
  );
}

/**
 * One side's action: a circle with its symbol, and its label under it when the row has room, which stretches under
 * the finger past the button. Without the label the button still says it to a screen reader.
 */
function Panel({ side, action, labelled, translation, threshold, onArmed, onPress }: {
  side: Side; action: SwipeAction; labelled: boolean; translation: SharedValue<number>; threshold: number; onArmed: (side: Side, on: boolean) => void; onPress: () => void;
}) {
  const sign = side === "left" ? 1 : -1;
  useAnimatedReaction(
    () => translation.value * sign >= threshold,
    (on, before) => { if (before !== null && on !== before) runOnJS(onArmed)(side, on); },
    [threshold, sign, side, onArmed],
  );
  const slot = useAnimatedStyle(() => {
    const reveal = Math.max(translation.value * sign, 0);
    const entry = interpolate(reveal, [8, ACTION_WIDTH * 0.72], [0, 1], Extrapolation.CLAMP);
    return { opacity: entry, transform: [{ scale: interpolate(entry, [0, 1], [0.78, 1]) }] };
  });
  const circle = useAnimatedStyle(() => {
    const stretch = Math.max(translation.value * sign - ACTION_WIDTH, 0);
    return { width: CIRCLE + stretch, transform: [{ translateX: side === "left" ? 0 : -stretch }] };
  });
  const icon = useAnimatedStyle(() => {
    const reveal = Math.max(translation.value * sign, 0);
    const stretch = Math.max(reveal - ACTION_WIDTH, 0);
    const arming = interpolate(reveal, [threshold, threshold + 20], [0, 1], Extrapolation.CLAMP);
    return { transform: [{ translateX: sign * stretch * (0.5 + arming * 0.5) }] };
  });
  const label = useAnimatedStyle(() => ({ opacity: interpolate(translation.value * sign, [threshold - 24, threshold], [1, 0], Extrapolation.CLAMP) }));
  return (
    <View style={{ width: ACTION_WIDTH, height: "100%" }} className="bg-grouped-card">
      <Animated.View style={[{ flex: 1 }, slot]}>
        <Pressable accessibilityRole="button" accessibilityLabel={action.label} onPress={onPress}
          style={({ pressed }) => ({ flex: 1, alignItems: "center", justifyContent: "center", gap: 4, opacity: pressed ? 0.72 : 1 })}>
          <View style={{ width: CIRCLE, height: CIRCLE }}>
            <Animated.View className={action.tone === "danger" ? "bg-danger-foreground" : "bg-primary"}
              style={[{ position: "absolute", top: 0, left: 0, height: CIRCLE, borderRadius: 999 }, circle]} />
            <Animated.View style={[{ position: "absolute", top: 0, left: 0, width: CIRCLE, height: CIRCLE, alignItems: "center", justifyContent: "center" }, icon]}>
              <SymbolView name={action.icon} size={15} type="monochrome"
                tintColorClassName="accent-primary-foreground" />
            </Animated.View>
          </View>
          {labelled ? (
            <Animated.View style={label}>
              <Text numberOfLines={1} maxFontSizeMultiplier={1.1} className="text-3xs font-t3-medium text-foreground-muted">{action.label}</Text>
            </Animated.View>
          ) : null}
        </Pressable>
      </Animated.View>
    </View>
  );
}
