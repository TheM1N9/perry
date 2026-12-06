// From T3 Code's apps/mobile/src/components/CompactBrandTitle.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: Perry's mark (its app icon, mobile/assets/icon.png) and name in place of T3's wordmark, "Code" and
// its stage badge (Perry has no beta); the name in the foreground colour, since it is the whole wordmark; and no
// iPad title offset (Perry's phone app runs on phones only).
import { Image, Platform, View } from "react-native";

import { AppText as Text } from "./ui/AppText";
import { useAndroidControlSizing } from "./ui/useAndroidControlSizing";

const BRAND_MAX_FONT_SCALE = 1.4;
const BRAND_NAME = "Perry";
const BRAND_MARK = require("../../../assets/icon.png");

export function CompactBrandTitle(
  props: {
    readonly allowFontScaling?: boolean;
    readonly accessibilityLabel?: string;
  } = {},
) {
  const { scale } = useAndroidControlSizing();
  const markSize = Math.round(22 * scale);
  return (
    <View
      aria-level={1}
      accessibilityLabel={props.accessibilityLabel ?? BRAND_NAME}
      accessible
      role="heading"
      className="flex-row items-center gap-1.5"
      style={Platform.OS === "android" ? { gap: 5.25 * scale } : undefined}
    >
      <Image source={BRAND_MARK} style={{ width: markSize, height: markSize, borderRadius: Math.round(markSize * 0.24) }} />
      {/* A logo beside a fixed-size mark: it may grow with Dynamic Type, not crowd the bar. */}
      <Text
        allowFontScaling={props.allowFontScaling}
        maxFontSizeMultiplier={BRAND_MAX_FONT_SCALE}
        className="font-t3-semibold text-foreground"
        style={{ fontSize: 21 * scale, letterSpacing: -0.5 * scale }}
      >
        {BRAND_NAME}
      </Text>
    </View>
  );
}
