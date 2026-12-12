/**
 * The pieces the onboarding screens share: Perry's landing-page look (paper, ink, teal) and its motion.
 *
 * The screens keep to these colours in the phone's dark mode too: they are a first meeting, drawn on paper like the
 * landing page. Headings use the app's own font (Inter Tight, medium) at the landing page's letter-spacing: Fraunces is
 * not bundled, and adding it would mean a new font package and a new native build for one title per screen.
 *
 * Motion is Reanimated's CSS animations and transitions: they run on the UI thread, hold no timers, and stop with the
 * view. Reduced motion keeps the fades and drops the movement and the loops.
 */
import { BlurView } from "expo-blur";
import { StatusBar, type StatusBarStyle } from "expo-status-bar";
import { useIsFocused } from "expo-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import Animated, { cubicBezier, useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, Ellipse, Path, RadialGradient, Stop } from "react-native-svg";
import { font } from "~/theme";

const SKY = require("../../assets/onboarding/sky.jpg");
const APP_ICON = require("../../assets/icon.png");

export const paper = {
  paper: "#f6f3ec", paper2: "#efebe2", ink: "#1b1a17", ink2: "#4a4740", ink3: "#85817a", hair: "rgba(27,26,23,0.1)",
  teal: "#1b9c90", tealSoft: "#e3f3f0", tealInk: "#137a70", amber: "#b26a00", amberSoft: "#fdf0dc", white: "#ffffff",
};

export const EASE_OUT = cubicBezier(0.23, 1, 0.32, 1);
/** Where something lands: ticks, pills, cards dropping in. */
export const SPRING_OUT = cubicBezier(0.34, 1.45, 0.64, 1);
/** The headline, then the subtext, the content, the actions: uneven, so it doesn't read as a metronome. */
export const WAVE = { head: 0, sub: 70, body: 130, actions: 200 } as const;

/** The status bar's style while this screen is the one in front: a screen under another one doesn't keep the bar. */
export function Bar({ style }: { style: StatusBarStyle }) {
  return useIsFocused() ? <StatusBar style={style} /> : null;
}

/**
 * Paper's alpha steps from clear to solid: eased (slow at both ends) so the photo melts into the paper with no edge, and
 * ends on exactly the paper's colour so whatever is under the sky continues it.
 */
const FADE = [[0, 0], [38, 0], [52, 0.12], [66, 0.4], [80, 0.78], [92, 0.96], [100, 1]] as const;
const FADE_IMAGE = `linear-gradient(to bottom, ${FADE.map(([at, alpha]) => `rgba(246,243,236,${alpha}) ${at}%`).join(", ")})`;

/**
 * The sky behind a screen: the photo covers the top `height` points (any phone's width, cropped from the middle) and
 * fades into paper at its bottom edge. It is one image and one gradient, painted once; nothing in it moves.
 */
export function Sky({ height }: { height: number }) {
  return (
    // Clipped: a cover-fitted image paints past its own frame on iOS, which was the band under the old photo.
    <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, height, overflow: "hidden" }}>
      <Image source={SKY} resizeMode="cover" style={StyleSheet.absoluteFill} accessibilityIgnoresInvertColors />
      <View style={[StyleSheet.absoluteFill, { experimental_backgroundImage: FADE_IMAGE }]} />
    </View>
  );
}

/**
 * A screen on paper: the safe areas kept, content padded at the sides, and a wash of the sky across the top so the
 * screens of the flow share one background. `sky` is how many points of it show below the status bar (0 for none).
 */
export function Page({ children, style, sky = 110 }: { children: ReactNode; style?: StyleProp<ViewStyle>; sky?: number }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.page, { paddingTop: insets.top + 8, paddingBottom: Math.max(insets.bottom, 16) + 8 }, style]}>
      {sky > 0 ? <Sky height={insets.top + sky} /> : null}
      {children}
    </View>
  );
}

/** One step of the entrance wave: fades in, and rises a little unless motion is reduced. */
export function Reveal({ delay = 0, rise = 10, children, style }: { delay?: number; rise?: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const keyframes = useMemo(() => ({ from: { opacity: 0, transform: [{ translateY: reduced ? 0 : rise }] }, to: { opacity: 1, transform: [{ translateY: 0 }] } }), [reduced, rise]);
  return (
    <Animated.View style={[style, { animationName: keyframes, animationDuration: reduced ? 240 : 560, animationDelay: delay, animationTimingFunction: EASE_OUT, animationFillMode: "both" }]}>
      {children}
    </Animated.View>
  );
}

/** Perry's slow bob, only while the screen is the one in front and motion isn't reduced. */
export function Bob({ children, style, lift = 6 }: { children: ReactNode; style?: StyleProp<ViewStyle>; lift?: number }) {
  const reduced = useReducedMotion();
  const focused = useIsFocused();
  const keyframes = useMemo(() => ({ from: { transform: [{ translateY: 0 }] }, to: { transform: [{ translateY: -lift }] } }), [lift]);
  const still = reduced || !focused;
  return (
    <Animated.View style={[style, still ? null : { animationName: keyframes, animationDuration: 2800, animationDelay: 900, animationIterationCount: "infinite", animationDirection: "alternate", animationTimingFunction: "ease-in-out" }]}>
      {children}
    </Animated.View>
  );
}

/**
 * Perry waving once: after he has risen into place, a few shrinking tilts about his feet. It runs on the UI thread, holds
 * no timer, and plays once. Reduced motion keeps him still.
 */
export function Wave({ children, style, delay = 900 }: { children: ReactNode; style?: StyleProp<ViewStyle>; delay?: number }) {
  const reduced = useReducedMotion();
  const keyframes = useMemo(() => ({
    "0%": { transform: [{ rotate: "0deg" }] },
    "18%": { transform: [{ rotate: "-5deg" }] },
    "38%": { transform: [{ rotate: "4deg" }] },
    "58%": { transform: [{ rotate: "-3deg" }] },
    "78%": { transform: [{ rotate: "1.5deg" }] },
    "100%": { transform: [{ rotate: "0deg" }] },
  }), []);
  return (
    <Animated.View style={[style, reduced ? null : { transformOrigin: "50% 100%", animationName: keyframes, animationDuration: 1300, animationDelay: delay, animationTimingFunction: "ease-in-out", animationFillMode: "both" }]}>
      {children}
    </Animated.View>
  );
}

/** A soft shadow under Perry's feet, so he stands on the page and doesn't float over it. */
export function Ground({ width = 150, height = 22 }: { width?: number; height?: number }) {
  return (
    <Svg width={width} height={height} viewBox="0 0 100 14" preserveAspectRatio="none" pointerEvents="none">
      <Defs>
        <RadialGradient id="ground" cx="50" cy="7" rx="50" ry="7" gradientUnits="userSpaceOnUse">
          <Stop offset="0" stopColor={paper.ink} stopOpacity={0.2} />
          <Stop offset="0.6" stopColor={paper.ink} stopOpacity={0.07} />
          <Stop offset="1" stopColor={paper.ink} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Ellipse cx="50" cy="7" rx="50" ry="7" fill="url(#ground)" />
    </Svg>
  );
}

/** Scales to 0.97 while pressed, and commits on release. */
export function Press({ onPress, disabled, label, hint, role = "button", children, style, hitSlop }: {
  onPress: () => void; disabled?: boolean; label: string; hint?: string; role?: "button" | "link"; children: ReactNode; style?: StyleProp<ViewStyle>; hitSlop?: number;
}) {
  const [down, setDown] = useState(false);
  // A press that is left (disabled while pressed, or the screen going away) never leaves the button small.
  useEffect(() => { if (disabled) setDown(false); }, [disabled]);
  return (
    <Pressable accessibilityRole={role} accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled: Boolean(disabled) }} disabled={disabled}
      hitSlop={hitSlop} pressRetentionOffset={24} onPressIn={() => setDown(true)} onPressOut={() => setDown(false)} onPress={onPress}>
      <Animated.View style={[style, { transform: [{ scale: down ? 0.97 : 1 }], transitionProperty: "transform", transitionDuration: 130, transitionTimingFunction: EASE_OUT }]}>
        {children}
      </Animated.View>
    </Pressable>
  );
}

export function Tick({ size = 18, color = paper.white }: { size?: number; color?: string }) {
  const reduced = useReducedMotion();
  const keyframes = useMemo(() => ({ from: { opacity: 0, transform: [{ scale: reduced ? 1 : 0.55 }] }, to: { opacity: 1, transform: [{ scale: 1 }] } }), [reduced]);
  return (
    <Animated.View style={{ animationName: keyframes, animationDuration: 320, animationTimingFunction: SPRING_OUT, animationFillMode: "both" }}>
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round"><Path d="M5 12.5l4.5 4.5L19 7.5" /></Svg>
    </Animated.View>
  );
}

/** The full-width ink button. `state`: a spinner while it works, then a tick, in the same button. */
export function Primary({ label, onPress, state = "idle", disabled }: { label: string; onPress: () => void; state?: "idle" | "busy" | "done"; disabled?: boolean }) {
  return (
    <Press label={state === "busy" ? `${label}, working` : state === "done" ? "Connected" : label} onPress={onPress} disabled={disabled || state !== "idle"}
      style={[styles.button, { backgroundColor: paper.ink, opacity: disabled && state === "idle" ? 0.4 : 1 }]}>
      {state === "busy" ? <ActivityIndicator color={paper.white} /> : state === "done" ? <Tick /> : <Text style={[styles.buttonText, font("semibold"), { color: paper.white }]}>{label}</Text>}
    </Press>
  );
}

/** The quiet text button under a primary one. */
export function Quiet({ label, onPress, color = paper.ink3, disabled }: { label: string; onPress: () => void; color?: string; disabled?: boolean }) {
  return (
    <Press label={label} onPress={onPress} disabled={disabled} style={[styles.button, { backgroundColor: "transparent", height: 44 }]}>
      <Text style={[styles.buttonText, font("medium"), { color }]}>{label}</Text>
    </Press>
  );
}

/** The landing page's title: medium weight, tight, the accent words in ink-3. */
export function Title({ children, align = "left", size = 32, color = paper.ink }: { children: ReactNode; align?: TextStyle["textAlign"]; size?: number; color?: string }) {
  return (
    <Text accessibilityRole="header" maxFontSizeMultiplier={1.3} style={[font("medium"), { fontSize: size, lineHeight: size * 1.1, letterSpacing: -size * 0.02, color, textAlign: align }]}>
      {children}
    </Text>
  );
}

export const Accent = ({ children, color = paper.ink3 }: { children: ReactNode; color?: string }) => <Text style={{ color }}>{children}</Text>;

export function Sub({ children, align = "left", color = paper.ink3 }: { children: ReactNode; align?: TextStyle["textAlign"]; color?: string }) {
  return <Text maxFontSizeMultiplier={1.4} style={[font("regular"), { fontSize: 15, lineHeight: 22, color, textAlign: align, marginTop: 8 }]}>{children}</Text>;
}

/** A frosted card: the landing page's glass. The blur is static, never animated. */
export function Glass({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.glass, style]}>
      <BlurView intensity={40} tint="light" style={StyleSheet.absoluteFill} />
      <View style={styles.glassBody}>{children}</View>
    </View>
  );
}

/** A notification as the lock screen draws it. It drops in with a spring, after its own delay. */
export function Notification({ title, body, extra, delay = 0, tilt = 0, inset = 0, side = "left" }: {
  title: string; body: string; extra?: ReactNode; delay?: number; tilt?: number; inset?: number; side?: "left" | "right";
}) {
  const reduced = useReducedMotion();
  const keyframes = useMemo(() => ({
    from: { opacity: 0, transform: [{ translateY: reduced ? 0 : -34 }, { scale: reduced ? 1 : 0.96 }] },
    to: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] },
  }), [reduced]);
  return (
    <View style={{ [side === "left" ? "marginLeft" : "marginRight"]: inset, transform: [{ rotate: reduced ? "0deg" : `${tilt}deg` }] }}>
      <Animated.View style={{ animationName: keyframes, animationDuration: reduced ? 260 : 700, animationDelay: delay, animationTimingFunction: reduced ? EASE_OUT : SPRING_OUT, animationFillMode: "both" }}>
        <Glass>
          <View style={styles.notice}>
            <Image source={APP_ICON} accessibilityIgnoresInvertColors style={styles.noticeIcon} />
            <View style={{ flex: 1 }}>
              <View style={styles.noticeHead}>
                <Text style={[font("semibold"), { fontSize: 13, color: paper.ink }]}>{title}</Text>
                <Text style={[font("regular"), { fontSize: 11.5, color: paper.ink3 }]}>now</Text>
              </View>
              <Text style={[font("regular"), { fontSize: 13, color: paper.ink2, marginTop: 1 }]}>{body}</Text>
              {extra}
            </View>
          </View>
        </Glass>
      </Animated.View>
    </View>
  );
}

/** What went wrong, in words, on paper. */
export function Problem({ message, dark }: { message: string; dark?: boolean }) {
  return (
    <View accessibilityRole="alert" style={[styles.problem, dark ? { backgroundColor: "rgba(255,255,255,0.14)" } : { backgroundColor: paper.amberSoft }]}>
      <Text style={[font("medium"), { fontSize: 13.5, lineHeight: 19, color: dark ? paper.white : paper.amber }]}>{message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: paper.paper, paddingHorizontal: 22 },
  button: { height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center", flexDirection: "row", alignSelf: "stretch" },
  buttonText: { fontSize: 15.5 },
  glass: { borderRadius: 18, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, borderColor: paper.hair, backgroundColor: "rgba(255,255,255,0.5)", shadowColor: "#46320f", shadowOpacity: 0.12, shadowRadius: 14, shadowOffset: { width: 0, height: 6 } },
  glassBody: { backgroundColor: "rgba(255,255,255,0.55)" },
  notice: { flexDirection: "row", gap: 10, padding: 11 },
  noticeIcon: { width: 30, height: 30, borderRadius: 7, borderCurve: "continuous" },
  noticeHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  problem: { borderRadius: 14, paddingHorizontal: 14, paddingVertical: 11 },
});
