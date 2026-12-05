/**
 * The Board's small motions: statuses that neither flash nor flicker, the haptics an answer gives, the thin line
 * shown while the Board updates, and a row's fade as it leaves. Reduce Motion keeps the fades and drops the rest.
 */
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import Animated, { cancelAnimation, Easing, FadeIn, FadeOut, LinearTransition, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";

/** A status waits this long before it shows, and once shown stays at least as long. */
const STEADY_MS = 400;

/** `on`, steadied: true only after it has been on for 0.4 s (or `waitMs`), and then for at least as long. */
export function useSteady(on: boolean, waitMs = STEADY_MS): boolean {
  const [shown, setShown] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    if (on === shown) return;
    const wait = on ? waitMs : Math.max(0, waitMs - (Date.now() - since.current));
    const timer = setTimeout(() => {
      if (on) since.current = Date.now();
      setShown(on);
    }, wait);
    return () => clearTimeout(timer);
  }, [on, shown, waitMs]);
  return shown;
}

export const haptic = {
  /** Allow once, an answer sent. */
  success: () => { if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined); },
  /** Decline. */
  light: () => { if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined); },
};

/** An answered row fades out in 140 ms, always; the list closing the gap is skipped under Reduce Motion. */
export const ROW_EXIT = FadeOut.duration(140).reduceMotion(ReduceMotion.Never);
export const ROW_LAYOUT = LinearTransition.duration(180).reduceMotion(ReduceMotion.System);
/** A lane or a line coming in: a plain fade, as under Reduce Motion. */
export const FADE_IN = FadeIn.duration(140).reduceMotion(ReduceMotion.Never);

/** The thin line along the top while the Board updates: shown after 0.4 s, never a blank spinner. */
export function ProgressLine({ active }: { active: boolean }) {
  const shown = useSteady(active);
  const reduce = useReducedMotion();
  const [width, setWidth] = useState(0);
  const travel = useSharedValue(0);
  useEffect(() => {
    if (!shown || reduce || width <= 0) return;
    travel.set(0);
    travel.set(withRepeat(withTiming(1, { duration: 1100, easing: Easing.inOut(Easing.quad) }), -1, false));
    return () => cancelAnimation(travel);
  }, [shown, reduce, width, travel]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: -width / 3 + travel.value * (width + width / 3) }] }));
  return (
    <View accessibilityElementsHidden={!shown} importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
      accessibilityRole="progressbar" accessibilityLabel={shown ? "Updating the Board" : undefined}
      className="h-0.5 w-full overflow-hidden" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {shown ? reduce
        ? <View className="h-full w-full bg-primary opacity-60" />
        : <Animated.View className="h-full bg-primary" style={[{ width: width / 3 }, style]} />
        : null}
    </View>
  );
}
