// From T3 Code's apps/mobile/src/components/ui/useControlTheme.ts, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
import { useAppearancePreferences } from "../../features/settings/appearance/AppearancePreferencesProvider";

export function useControlTheme() {
  const { themeId, themeAppearance, themeVariables, systemColorsActive, appearance } =
    useAppearancePreferences();
  return {
    themeId,
    colorScheme: themeAppearance,
    colors: themeVariables,
    systemColorsActive,
    fontSize: appearance.baseFontSize,
  };
}
