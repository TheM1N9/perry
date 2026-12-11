/**
 * The 0 to 1 sweep behind the thin "updating" lines. It runs on React Native's native driver: Reanimated's `withRepeat`
 * commits to the shadow tree on every frame, which can hold back the JS commits of a heavy list beside it (T3's
 * docs/internals/16_performance-regressions.md, "Mobile looping animations"). Here the loop is handed to the native
 * side once and costs the JS thread nothing while it runs.
 *
 * It runs only while `active`, with the screen in focus and Reduce Motion off, and stops with the component.
 */
import { useEffect, useState } from "react";
import { Animated, Easing } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { useIsFocused } from "expo-router";

const SWEEP_MS = 1100;

export function useSlideLoop(active: boolean): { progress: Animated.Value; reduced: boolean } {
  // One value for the life of the component; the lazy initializer builds it once.
  const [progress] = useState(() => new Animated.Value(0));
  const reduced = useReducedMotion();
  const focused = useIsFocused();
  useEffect(() => {
    if (!active || reduced || !focused) return;
    progress.setValue(0);
    const loop = Animated.loop(Animated.timing(progress, { toValue: 1, duration: SWEEP_MS, easing: Easing.inOut(Easing.quad), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [active, reduced, focused, progress]);
  return { progress, reduced };
}
