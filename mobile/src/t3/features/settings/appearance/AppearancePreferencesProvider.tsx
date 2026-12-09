/**
 * Perry's stand-in for a T3 Code module the ported kit (src/t3) reads. Adapted from T3 Code,
 * Copyright (c) 2026 T3 Tools Inc. See licenses/t3code-LICENSE.
 */
// T3 lets the owner choose among themes, fonts and text sizes and keeps the choice. Perry has one theme that
// follows the phone's light or dark setting, text at the phone's own size, Inter Tight and JetBrains Mono (the
// system's fonts until they load), and math left off, as T3 starts it: the kit reads only this much of it.
import { Platform, useColorScheme } from "react-native";
import { font } from "../../../../theme";
import { DEFAULT_BASE_FONT_SIZE } from "../../../lib/appearancePreferences";
import type { MobileThemeAppearance, MobileThemeVariables } from "../../../lib/mobileTheme";
import theme from "../../../theme/perry-theme.json";

const appearance = { baseFontSize: DEFAULT_BASE_FONT_SIZE } as const;
const SYSTEM_FAMILY = Platform.OS === "ios" ? "System" : "sans-serif";
const SYSTEM_MONO_FAMILY = Platform.OS === "ios" ? "ui-monospace" : "monospace";

export function useAppearancePreferences() {
  const themeAppearance: MobileThemeAppearance = useColorScheme() === "dark" ? "dark" : "light";
  const themeVariables: MobileThemeVariables = theme[themeAppearance];
  const fontFamilies = {
    regular: font("regular").fontFamily ?? SYSTEM_FAMILY,
    medium: font("medium").fontFamily ?? SYSTEM_FAMILY,
    bold: font("semibold").fontFamily ?? SYSTEM_FAMILY,
  };
  const mono = font("mono").fontFamily;
  const monoFontFamily = mono === "JetBrainsMono_400Regular" ? mono : SYSTEM_MONO_FAMILY;
  return {
    appearance,
    themeId: "perry",
    themeAppearance,
    themeVariables,
    systemColorsActive: false,
    fontFamilies,
    monoFontFamily,
    mathRenderingEnabled: false,
  } as const;
}
