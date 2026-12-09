/**
 * The bars over Perry's own screens, as T3 Code draws its pages' bars (src/t3/native/glass-header-options.ts): clear,
 * with the page scrolling under it and iOS 26's scroll-edge blur, the title at 18 in bold, Back as its chevron alone,
 * and icons in the foreground's colour, not the brand's. Where an iPhone has no liquid glass (and on Android and the
 * web) the bar is the screen's own colour. A tab's own screen puts its name at the top left instead, large, where
 * T3's lists put their brand (`tabTitle`), with its buttons round on the right.
 *
 * Under a clear bar a page must scroll with automatic insets (every scroll view here does), or start below the bar.
 */
import type { Stack } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useState, type ComponentProps, type ReactNode } from "react";
import { Platform, View } from "react-native";
import type { Connection } from "~/perry/connection";
import { usePerry } from "~/perry/provider";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { GLASS_HEADER_OPTIONS } from "~/t3/native/glass-header-options";
import { nativeHeaderScrollEdgeEffects } from "~/t3/native/scrollEdgeEffects";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "~/t3/native/native-glass";
import { font } from "~/theme";
import { useSteady } from "./steady";

export type ScreenOptions = Exclude<NonNullable<ComponentProps<typeof Stack.Screen>["options"]>, (...args: never[]) => unknown>;

/** A page's bar: T3's glass bar in Perry's type and colours. */
export function useGlassHeader(): ScreenOptions {
  const theme = useUniwindTheme();
  return {
    ...GLASS_HEADER_OPTIONS,
    headerTitleStyle: { ...font("bold"), fontSize: 18, color: theme["--color-foreground"] },
    headerTintColor: theme["--color-icon"],
    headerStyle: { backgroundColor: NATIVE_LIQUID_GLASS_SUPPORTED ? "transparent" : theme["--color-screen"] },
    contentStyle: { backgroundColor: theme["--color-screen"] },
  };
}

/** A tab's name in its bar: T3's large title (26, bold), or a line in its place such as "Perry is paused". */
function TabTitle({ title, tone, testID }: { title: string; tone?: "warning"; testID?: string }) {
  return (
    <Text testID={testID} accessibilityRole="header" numberOfLines={1} maxFontSizeMultiplier={1.4}
      className={tone === "warning" ? "font-t3-bold text-warning-foreground" : "font-t3-bold text-foreground"}
      style={{ fontSize: tone ? 22 : 26, letterSpacing: -0.4, paddingHorizontal: Platform.OS === "ios" ? 6 : 0 }}>
      {title}
    </Text>
  );
}

/**
 * A tab's bar: its name at the top left. On an iPhone it is the bar's leading item without the glass a button gets;
 * elsewhere the title, aligned left. What scrolls under it is hidden by the screen's own colour (BehindBar): iOS's blur
 * leaves rows showing through a name this large. `shown` replaces the name on screen (the Board's "Perry is paused"), while the
 * tab keeps its name for Back and the system.
 */
export function tabTitle(title: string, shown?: { title: string; tone?: "warning"; testID?: string }): ScreenOptions {
  const label = <TabTitle title={shown?.title ?? title} tone={shown?.tone} testID={shown?.testID} />;
  return Platform.OS === "ios"
    ? { title, headerTitle: "", ...(NATIVE_LIQUID_GLASS_SUPPORTED ? { scrollEdgeEffects: { ...nativeHeaderScrollEdgeEffects(Platform.OS, Platform.Version), top: "hidden" } } : {}), unstable_headerLeftItems: () => [{ type: "custom", element: label, hidesSharedBackground: true }] }
    : { title, headerTitleAlign: "left", headerTitle: () => label };
}

/** Why Perry is out of reach, in a bar's few words; null while it is there or being connected to. */
export function awayWords(connection: Connection): string | null {
  switch (connection.status) {
    case "offline": return connection.cause === "phone" ? "You're offline" : "Can't reach Perry";
    case "outdated":
    case "unauthorized": return "Can't reach Perry";
    case "restarting": return "Perry is restarting…";
    default: return null;
  }
}

/** A bar waits this long before it says so, so a quick reconnect doesn't flash it. */
const AWAY_AFTER_MS = 800;

/**
 * What a tab's bar says in place of its name while Perry is out of reach, as Chats' does: the notice that says more is
 * at the top of the list, which may be scrolled away. It stays while the next look connects.
 */
export function useAwayTitle(): { title: string; tone: "warning" } | undefined {
  const { connection } = usePerry();
  const words = awayWords(connection);
  const [last, setLast] = useState(words);
  if (words !== null && words !== last) setLast(words);
  const shown = useSteady(words !== null || (connection.status === "connecting" && last !== null), AWAY_AFTER_MS);
  if (connection.status === "online" && !shown && last !== null) setLast(null);
  return shown && last ? { title: last, tone: "warning" } : undefined;
}

/** Under a tab's clear bar, over its list: the screen's own colour, so no row shows through the tab's name. Put it after the list. */
export function BehindBar() {
  const bar = useHeaderHeight();
  return NATIVE_LIQUID_GLASS_SUPPORTED ? <View pointerEvents="none" className="absolute inset-x-0 top-0 z-10 bg-screen" style={{ height: bar }} /> : null;
}

/**
 * What is pinned to the top of a page (a list's thin updating line): just under the bar, over the page as it scrolls.
 * Under a clear bar the page starts at the screen's top, so it sits the bar's height down; under a solid one, at 0.
 */
export function UnderBar({ children }: { children: ReactNode }) {
  const bar = useHeaderHeight();
  return <View pointerEvents="none" className="absolute inset-x-0 z-10" style={{ top: NATIVE_LIQUID_GLASS_SUPPORTED ? bar : 0 }}>{children}</View>;
}
