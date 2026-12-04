/**
 * Perry's stand-in for a T3 Code module the ported kit (src/t3) reads. Adapted from T3 Code,
 * Copyright (c) 2026 T3 Tools Inc. See licenses/t3code-LICENSE.
 */
// T3 lets the owner choose among themes, fonts and text sizes and keeps the choice. Perry has one theme that
// follows the phone's light or dark setting, and text at the phone's own size: the kit reads only this much of it.
import { useColorScheme } from "react-native";
import { DEFAULT_BASE_FONT_SIZE } from "../../../lib/appearancePreferences";
import type { MobileThemeAppearance, MobileThemeVariables } from "../../../lib/mobileTheme";
import theme from "../../../theme/perry-theme.json";

const appearance = { baseFontSize: DEFAULT_BASE_FONT_SIZE } as const;

export function useAppearancePreferences() {
  const themeAppearance: MobileThemeAppearance = useColorScheme() === "dark" ? "dark" : "light";
  const themeVariables: MobileThemeVariables = theme[themeAppearance];
  return { appearance, themeId: "perry", themeAppearance, themeVariables, systemColorsActive: false } as const;
}
