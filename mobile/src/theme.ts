/**
 * Perry's design tokens, ported from the dashboard: colours and radius from
 * app/globals.css (:root and .dark), spacing from docs/design-spacing.md.
 * Change them there first.
 */
import { isLoaded } from "expo-font";
import { Platform, useColorScheme, type TextStyle } from "react-native";

const light = {
  background: "#ffffff", foreground: "#1d1d1f", card: "#ffffff",
  primary: "#0c7a70", primaryForeground: "#ffffff", brandSoft: "#e6f4f2",
  secondary: "#f5f5f7", muted: "#f5f5f7", mutedForeground: "#66666b",
  destructive: "#c4221a", warning: "#9a5200", warningSoft: "#fdf3e3", success: "#1a7a3c",
  border: "#e5e5ea", input: "#d8d8de",
};

const dark: typeof light = {
  background: "#0c0c0e", foreground: "#f2f2f4", card: "#141417",
  primary: "#5fd4c8", primaryForeground: "#04201d", brandSoft: "#0f2a27",
  secondary: "#1c1c20", muted: "#1c1c20", mutedForeground: "#a0a0a8",
  destructive: "#ff7a70", warning: "#f0b44c", warningSoft: "#2a2010", success: "#6fd394",
  border: "rgba(255, 255, 255, 0.09)", input: "rgba(255, 255, 255, 0.14)",
};

export type Colors = typeof light;

/** Follows the system's light or dark setting. */
export function useColors(): Colors {
  return useColorScheme() === "dark" ? dark : light;
}

/** --radius is 0.625rem (10); the others are the same multiples as the dashboard's. */
export const radius = { sm: 6, md: 8, lg: 10, xl: 14 };

/** Tailwind's scale, one step is 4. */
export const space = { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24, 8: 32 };

/** The smallest touch target. */
export const TARGET = 44;

/**
 * Sizes before Dynamic Type, which React Native applies to every Text. Inputs stay at 16.
 * Body text is 16 (T3 Code's phone body), muted and secondary text 14 (its footnote), meta 12 (its caption).
 */
export const size = { xs: 12, sm: 14, md: 15, base: 16, lg: 18, xl: 22 };

export const fonts = {
  regular: "InterTight_400Regular",
  medium: "InterTight_500Medium",
  semibold: "InterTight_600SemiBold",
  bold: "InterTight_700Bold",
  mono: "JetBrainsMono_400Regular",
};

const fallback: Record<keyof typeof fonts, TextStyle> = {
  regular: { fontWeight: "400" },
  medium: { fontWeight: "500" },
  semibold: { fontWeight: "600" },
  bold: { fontWeight: "700" },
  mono: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
};

/** Inter Tight or JetBrains Mono, or the system's font if they did not load. */
export function font(weight: keyof typeof fonts): TextStyle {
  return isLoaded(fonts[weight]) ? { fontFamily: fonts[weight] } : fallback[weight];
}
