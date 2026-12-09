/**
 * The Board's small motions: statuses that neither flash nor flicker, the haptics an answer gives, the thin line
 * shown while the Board updates, a fade for what comes in, and Collapse for what goes. Reduce Motion keeps the fades
 * and drops the rest.
 *
 * Nothing moves over anything else. What comes in takes its place at once and only fades in. What goes fades where it
 * is, still holding its place, then its height and the gap after it close, so whatever follows rises with the layout
 * itself, frame by frame. No exiting "ghost" or sliding sibling, which is what drew rows over each other.
 */
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, View } from "react-native";
import Animated, { cancelAnimation, Easing, FadeIn, ReduceMotion, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";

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

/** A lane, a row or a line coming in: a plain fade where it lands, as under Reduce Motion. */
export const FADE_IN = FadeIn.duration(140).reduceMotion(ReduceMotion.Never);

/** Collapse's two steps: the fade, always, and the closing, skipped under Reduce Motion. */
const FADE_OUT_MS = 140;
const CLOSE_MS = 180;

/**
 * What goes: while `leaving`, its content fades out in place (140 ms), then its height, and `gap` (the space its
 * parent puts after it), close (180 ms). `onGone` is told once it takes no space, for its owner to remove it.
 */
export function Collapse({ leaving, gap = 0, onGone, children }: { leaving: boolean; gap?: number; onGone?: () => void; children: ReactNode }) {
  const height = useSharedValue(0);
  // 0 shown, 0 to 1 fading, 1 to 2 closing.
  const progress = useSharedValue(0);
  const gone = useRef(onGone);
  useEffect(() => { gone.current = onGone; }, [onGone]);
  const done = useCallback(() => gone.current?.(), []);
  useEffect(() => {
    // Not going after all (something new came in while it went): shown again whole, and measured again.
    if (!leaving) { cancelAnimation(progress); progress.set(0); return; }
    progress.set(withSequence(
      withTiming(1, { duration: FADE_OUT_MS, easing: Easing.out(Easing.quad), reduceMotion: ReduceMotion.Never }),
      withTiming(2, { duration: CLOSE_MS, easing: Easing.inOut(Easing.quad), reduceMotion: ReduceMotion.System }, (finished) => { if (finished) runOnJS(done)(); }),
    ));
    return () => cancelAnimation(progress);
  }, [leaving, progress, done]);
  const style = useAnimatedStyle(() => {
    const p = progress.value;
    if (p <= 0) return { opacity: 1, height: "auto", marginBottom: 0 };
    const closing = Math.max(0, p - 1);
    // Its height held from the moment it starts to go, so nothing inside changes what follows until it closes.
    return { opacity: Math.max(0, 1 - p), height: height.value * (1 - closing), marginBottom: -gap * closing };
  });
  return (
    <Animated.View style={style} className="overflow-hidden"
      onLayout={(event) => { if (progress.get() === 0) height.set(event.nativeEvent.layout.height); }}>
      {children}
    </Animated.View>
  );
}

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
