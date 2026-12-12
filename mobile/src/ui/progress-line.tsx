/**
 * A thin line under the header while a list updates behind what it already shows (the Chats list painted from the
 * cache). A short bar slides across it; with Reduce Motion it stands still. The sweep runs on the native driver
 * (slide-loop.ts) and stops with the screen, whether it unmounts or only loses focus.
 */
import { useState } from "react";
import { Animated, View } from "react-native";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { useSlideLoop } from "./slide-loop";

export function ProgressLine({ label }: { label: string }) {
  const theme = useUniwindTheme();
  const [width, setWidth] = useState(0);
  const { progress, reduced } = useSlideLoop(true);
  const translateX = reduced ? 0 : progress.interpolate({ inputRange: [0, 1], outputRange: [-0.3 * width, width] });
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} testID="progress-line"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ height: 2, overflow: "hidden", backgroundColor: theme["--color-border-subtle"] }}>
      <Animated.View style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: "30%", backgroundColor: theme["--color-primary"], transform: [{ translateX }] }} />
    </View>
  );
}
