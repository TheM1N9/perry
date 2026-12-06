/** The gear in the Chats header that opens Settings, a page pushed over the tabs ((paired)/settings). */
import { router } from "expo-router";
import { Pressable } from "react-native";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";

export function SettingsButton() {
  return (
    <Pressable testID="open-settings" accessibilityRole="button" accessibilityLabel="Settings" onPress={() => router.push("/settings")} hitSlop={8}
      className="min-h-[44px] min-w-[44px] items-center justify-center active:opacity-60">
      {/* A browser has no SF Symbols: the word instead. */}
      <SymbolView name="gearshape" size={22} tintColorClassName="accent-primary-text" type="monochrome" weight="regular"
        fallback={<Text className="font-t3-medium text-base text-primary-text">Settings</Text>} />
    </Pressable>
  );
}
