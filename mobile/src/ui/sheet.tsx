/**
 * A sheet of Perry's own over a screen: its name and Close, which stay in reach, over what scrolls. As tall as what it
 * holds on iPhone (sheetOptions, (paired)/_layout.tsx) and kept above the keyboard; a page of its own on Android.
 */
import { router } from "expo-router";
import type { ReactNode } from "react";
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";

export function Sheet({ title, testID, children }: { title: string; testID: string; children: ReactNode }) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardState((state) => state.height);
  return (
    <KeyboardAvoidingView testID={testID} automaticOffset behavior="padding" collapsable={false} className={Platform.OS === "android" ? "flex-1 bg-sheet-solid" : "bg-sheet-solid"}>
      <View className="flex-row items-center justify-between px-4 pb-[14px] pl-5" style={{ paddingTop: 14 + (Platform.OS === "android" ? insets.top : 0) }}>
        <Text accessibilityRole="header" className="font-t3-bold text-lg text-foreground">{title}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => router.back()} hitSlop={6} className="size-[36px] items-center justify-center rounded-full bg-subtle-strong active:opacity-60">
          <SymbolView name="xmark" size={15} weight="semibold" tintColorClassName="accent-icon" type="monochrome" />
        </Pressable>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" style={Platform.OS === "android" ? { flex: 1 } : { flexGrow: 0, maxHeight: height * 0.86 - 64 - keyboard }} contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }} contentContainerClassName="gap-[14px] px-4">
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
