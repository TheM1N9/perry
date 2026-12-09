/** Each tab's own stack: the native header with its title, and room for the screens that open from it. */
import { Stack } from "expo-router";
import { Platform } from "react-native";
import { font, useColors } from "~/theme";
import { tabTitle, useGlassHeader, type ScreenOptions } from "./header";

/**
 * In a browser, Expo Router's tab bar floats over the top of the page (24 px down, 40 px tall), so each tab's header
 * starts under it there.
 */
const UNDER_WEB_TABS = Platform.OS === "web" ? { headerStatusBarHeight: 72 } : {};

/**
 * `options`: more of the tab's own header, such as Chats' Settings button. `glass`: T3's clear bar with the tab's name
 * large at the top left (./header.tsx), for a tab whose screen scrolls under its bar.
 */
export function TabStack({ title, options, glass = false }: { title: string; options?: ScreenOptions; glass?: boolean }) {
  const colors = useColors();
  const header = useGlassHeader();
  const plain: ScreenOptions = { headerStyle: { backgroundColor: colors.background }, headerTitleStyle: { fontFamily: font("semibold").fontFamily, color: colors.foreground }, headerShadowVisible: false, contentStyle: { backgroundColor: colors.background } };
  return (
    <Stack screenOptions={{ ...(glass ? header : plain), ...UNDER_WEB_TABS }}>
      <Stack.Screen name="index" options={{ title, ...(glass ? tabTitle(title) : {}), ...options }} />
    </Stack>
  );
}
