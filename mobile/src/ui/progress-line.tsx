/**
 * A thin line under the header while a list updates behind what it already shows (the Chats list painted from the
 * cache). A short bar slides across it; with Reduce Motion it stands still. The animation stops with the screen.
 */
import { useEffect, useState } from "react";
import { View } from "react-native";
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";

export function ProgressLine({ label }: { label: string }) {
  const theme = useUniwindTheme();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const at = useSharedValue(0);
  useEffect(() => {
    if (reduced) return;
    at.value = withRepeat(withTiming(1, { duration: 1100, easing: Easing.inOut(Easing.quad) }), -1, false);
    return () => cancelAnimation(at);
  }, [at, reduced]);
  const bar = useAnimatedStyle(() => ({ transform: [{ translateX: reduced ? 0 : -0.3 * width + at.value * 1.3 * width }] }));
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} testID="progress-line"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ height: 2, overflow: "hidden", backgroundColor: theme["--color-border-subtle"] }}>
      <Animated.View style={[{ position: "absolute", top: 0, bottom: 0, left: 0, width: "30%", backgroundColor: theme["--color-primary"] }, bar]} />
    </View>
  );
}
