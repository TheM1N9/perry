// From T3 Code's apps/mobile/src/native/glass-header-options.ts, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: Expo Router's stack options type, and no `unstable_navigationItemStyle`, which Perry's
// react-native-screens doesn't have (T3's fork does): a screen that wants its title at the leading edge puts it
// there itself (CompactBrandTitle in the header's left item); and no title style, so a title keeps the stack's own
// (Perry's typeface and colour), since a screen's style replaces the stack's rather than adding to it; for the same
// reason the bar's style and scroll-edge effects are set only with Liquid Glass.
import type { ComponentProps } from "react";
import type { Stack } from "expo-router";
import { Platform } from "react-native";

import { NATIVE_LIQUID_GLASS_SUPPORTED } from "./native-glass";
import { nativeHeaderScrollEdgeEffects } from "./scrollEdgeEffects";

export type AppScreenOptions = Exclude<NonNullable<ComponentProps<typeof Stack.Screen>["options"]>, (...args: never[]) => unknown>;

/** A transparent bar that content scrolls under, with UIKit's scroll-edge blur where it has one. */
export const GLASS_HEADER_OPTIONS: AppScreenOptions = {
  headerBackButtonDisplayMode: "minimal",
  headerBackTitle: "",
  headerLargeTitle: false,
  headerShadowVisible: false,
  headerShown: true,
  headerTransparent: NATIVE_LIQUID_GLASS_SUPPORTED,
  // Only with Liquid Glass: an unset key would still replace the stack's own header style.
  ...(NATIVE_LIQUID_GLASS_SUPPORTED
    ? { headerStyle: { backgroundColor: "transparent" }, scrollEdgeEffects: nativeHeaderScrollEdgeEffects(Platform.OS, Platform.Version) }
    : {}),
};
