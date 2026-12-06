/**
 * The round header buttons of the Chats home on Android and the web (iPhone has native bar buttons in their place):
 * the gear that opens Settings, a page pushed over the tabs ((paired)/settings), search's magnifier, and on the web
 * the pencil that starts a chat.
 */
import IconEdit from "@tabler/icons-react-native/IconEdit";
import IconSearch from "@tabler/icons-react-native/IconSearch";
import IconSettings from "@tabler/icons-react-native/IconSettings";
import { router } from "expo-router";
import { Pressable } from "react-native";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";

/** A browser has no SF Symbols: Tabler's, as Android's symbol table draws these. */
const WEB_ICONS = { gearshape: IconSettings, magnifyingglass: IconSearch, "square.and.pencil": IconEdit } as const;

/** A round button in the header: T3's tonal icon button at the header's size. */
export function HeaderRoundButton({ icon, accessibilityLabel, testID, disabled, onPress }: { icon: keyof typeof WEB_ICONS; accessibilityLabel: string; testID?: string; disabled?: boolean; onPress: () => void }) {
  const Fallback = WEB_ICONS[icon];
  const color = useUniwindTheme()["--color-secondary-foreground"];
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled} onPress={onPress} hitSlop={4} className="size-11 items-center justify-center rounded-full bg-secondary active:opacity-60"
      style={disabled ? { opacity: 0.4 } : undefined}>
      <SymbolView name={icon} size={20} tintColorClassName="accent-secondary-foreground" type="monochrome" weight="regular"
        fallback={<Fallback size={20} color={color} strokeWidth={2} />} />
    </Pressable>
  );
}

export function SettingsButton() {
  return <HeaderRoundButton testID="open-settings" icon="gearshape" accessibilityLabel="Settings" onPress={() => router.push("/settings")} />;
}
