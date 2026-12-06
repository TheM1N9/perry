// From T3 Code's apps/mobile/src/features/threads/floating-working-control.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry lifts the capsule over the composer: "Working for 12s" while a reply runs, beside the button back to the
// newest. Its edits: one status, the working one (no goals, queue, agents, previews, connection or extension
// status), and the button keeps Perry's words, "Jump to latest" (", Perry is working" while it is). It keeps T3's lift
// over a question card rising above the composer.
import { GlassContainer, GlassView } from "expo-glass-effect";
import { useEffect, useRef } from "react";
import { type LayoutChangeEvent, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { withUniwind } from "uniwind";

import { ControlPill } from "../../components/ui/ControlPill";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { ShimmeringWorkContent } from "./thread-work-log";

const CONTROL_HEIGHT = 38.5;
const CONTROL_GAP = 8;
const COMPOSER_CAPSULE_INSET = 6;
const GLASS_MERGE_SPACING = 12;
const CONTROL_ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);
const CONTROL_EXITING = FadeOut.duration(120).reduceMotion(ReduceMotion.System);
const CONTROL_TIMING = {
  duration: 240,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
} as const;
const CONTROL_ROW_GAP = 14;
const CONTROL_SEPARATION = (CONTROL_ROW_GAP + CONTROL_HEIGHT) / 2;

// Expo reapplies glass after layout or reattachment, restoring material UIKit can lose behind visible labels.
const UniwindGlassView = withUniwind(GlassView, {
  style: { fromClassName: "className" },
});
const UniwindGlassContainer = withUniwind(GlassContainer, {
  style: { fromClassName: "className" },
});
const AnimatedGlassView = Animated.createAnimatedComponent(UniwindGlassView);

const CONTROL_OVERLAY_OFFSET = CONTROL_HEIGHT + CONTROL_GAP - COMPOSER_CAPSULE_INSET;
export const FLOATING_WORKING_CONTROL_COVERAGE = CONTROL_OVERLAY_OFFSET + CONTROL_GAP;

export function FloatingWorkingControl(props: {
  readonly colorScheme: "light" | "dark";
  /** "Working for 12s" while a reply runs; null when nothing does. */
  readonly status: { readonly label: string; readonly testID?: string } | null;
  readonly showScrollToEnd: boolean;
  readonly scrollToEndLabel: string;
  readonly onScrollToEnd: () => void;
  readonly lift?: SharedValue<number>;
}) {
  const reducedMotion = useReducedMotion();
  const useGlass = NATIVE_LIQUID_GLASS_SUPPORTED;
  const separationProgress = useSharedValue(props.showScrollToEnd ? 1 : 0);

  useEffect(() => {
    separationProgress.set(withTiming(props.showScrollToEnd ? 1 : 0, CONTROL_TIMING));
  }, [props.showScrollToEnd, separationProgress]);

  const lift = props.lift;
  const liftStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -(lift?.value ?? 0) }],
  }));
  const arrowTransformStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -CONTROL_SEPARATION * (1 - separationProgress.value) }],
  }));
  const arrowContentStyle = useAnimatedStyle(() => ({
    opacity: separationProgress.value,
  }));
  // Animate an in-flow sizer for native glass layout. Measure labels at fixed width to avoid repeated animation retargeting.
  const capsuleWidth = useSharedValue<number | null>(null);
  const measuredWidthRef = useRef<number | null>(null);
  const handleLabelLayout = (event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    if (width === measuredWidthRef.current) {
      return;
    }
    const first = measuredWidthRef.current === null;
    measuredWidthRef.current = width;
    capsuleWidth.set(first ? width : withTiming(width, CONTROL_TIMING));
  };
  const hasStatus = props.status !== null;
  useEffect(() => {
    if (!hasStatus) {
      measuredWidthRef.current = null;
      capsuleWidth.set(null);
    }
  }, [capsuleWidth, hasStatus]);
  const capsuleStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: CONTROL_SEPARATION * (1 - separationProgress.value) }],
  }));
  const capsuleSizerStyle = useAnimatedStyle(() => ({
    width: capsuleWidth.value ?? 0,
  }));
  // Pressing the button hides it, so it must act on release, not press-in: React Native's
  // responder stays on a view removed mid-touch, and the next tap (often Send) is lost.
  if (!hasStatus && !props.showScrollToEnd) {
    return null;
  }
  const capsuleContent =
    props.status !== null ? (
      <View pointerEvents="none" className="h-11 items-center justify-center overflow-hidden">
        <Animated.View className="h-11" style={capsuleSizerStyle} />
        <View pointerEvents="none" className="absolute h-11 items-center justify-center">
          <View
            accessible
            accessibilityLabel={props.status.label}
            className="h-11 flex-row items-center px-4"
            onLayout={handleLabelLayout}
          >
            <ShimmeringWorkContent
              className="flex-none"
              textClassName="font-t3-medium"
              compact
              icon="brain"
              iconSubtleColor="transparent"
              label={props.status.label}
              showIcon={false}
              testID={props.status.testID}
            />
          </View>
        </View>
      </View>
    ) : null;
  const scrollToEnd = (
    <ControlPill
      accessibilityLabel={props.scrollToEndLabel}
      className={
        useGlass
          ? "h-11 w-11 bg-transparent"
          : "h-11 w-11 border border-border bg-glass-fallback shadow-md shadow-black/10"
      }
      disabled={!props.showScrollToEnd}
      icon={{ ios: "chevron.down", android: "keyboard_arrow_down" }}
      onPress={props.onScrollToEnd}
    />
  );
  return (
    <Animated.View
      pointerEvents="box-none"
      className="absolute left-0 right-0 z-20 items-center"
      style={[{ top: -CONTROL_OVERLAY_OFFSET }, liftStyle]}
      entering={useGlass || reducedMotion ? undefined : CONTROL_ENTERING}
      exiting={useGlass || reducedMotion ? undefined : CONTROL_EXITING}
    >
      {hasStatus && useGlass ? (
        <UniwindGlassContainer
          spacing={GLASS_MERGE_SPACING}
          pointerEvents="box-none"
          className="flex-row items-center gap-4"
        >
          <AnimatedGlassView
            colorScheme={props.colorScheme}
            glassEffectStyle="regular"
            isInteractive={false}
            pointerEvents="none"
            className="h-11 items-center justify-center overflow-hidden rounded-full"
            style={capsuleStyle}
          >
            {capsuleContent}
          </AnimatedGlassView>
          <AnimatedGlassView
            colorScheme={props.colorScheme}
            glassEffectStyle={{ style: props.showScrollToEnd ? "regular" : "none", animate: true }}
            isInteractive
            pointerEvents={props.showScrollToEnd ? "auto" : "none"}
            accessibilityElementsHidden={!props.showScrollToEnd}
            importantForAccessibility={props.showScrollToEnd ? "auto" : "no-hide-descendants"}
            className="h-11 w-11 items-center justify-center overflow-hidden rounded-full"
            style={arrowTransformStyle}
          >
            <Animated.View style={arrowContentStyle}>{scrollToEnd}</Animated.View>
          </AnimatedGlassView>
        </UniwindGlassContainer>
      ) : hasStatus ? (
        <View pointerEvents="box-none" className="flex-row items-center gap-4">
          <Animated.View
            pointerEvents="none"
            className="h-11 items-center justify-center overflow-hidden rounded-full border border-border bg-glass-fallback shadow-md shadow-black/10"
            style={capsuleStyle}
          >
            {capsuleContent}
          </Animated.View>
          <Animated.View
            pointerEvents={props.showScrollToEnd ? "auto" : "none"}
            accessibilityElementsHidden={!props.showScrollToEnd}
            importantForAccessibility={props.showScrollToEnd ? "auto" : "no-hide-descendants"}
            style={[arrowTransformStyle, arrowContentStyle]}
          >
            {scrollToEnd}
          </Animated.View>
        </View>
      ) : useGlass ? (
        <UniwindGlassView
          colorScheme={props.colorScheme}
          glassEffectStyle="regular"
          isInteractive
          className="h-11 w-11 items-center justify-center overflow-hidden rounded-full"
        >
          {scrollToEnd}
        </UniwindGlassView>
      ) : (
        scrollToEnd
      )}
    </Animated.View>
  );
}
