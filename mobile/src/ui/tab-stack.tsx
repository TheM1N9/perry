/** Each tab's own stack: the native header with its title, and room for the screens that open from it. */
import { Stack } from "expo-router";
import { Platform } from "react-native";
import { font, useColors } from "~/theme";

/**
 * In a browser, Expo Router's tab bar floats over the top of the page (24 px down, 40 px tall), so each tab's header
 * starts under it there.
 */
const UNDER_WEB_TABS = Platform.OS === "web" ? { headerStatusBarHeight: 72 } : {};

export function TabStack({ title }: { title: string }) {
  const colors = useColors();
  return (
    <Stack screenOptions={{ headerStyle: { backgroundColor: colors.background }, headerTitleStyle: { fontFamily: font("semibold").fontFamily, color: colors.foreground }, headerShadowVisible: false, contentStyle: { backgroundColor: colors.background }, ...UNDER_WEB_TABS }}>
      <Stack.Screen name="index" options={{ title }} />
    </Stack>
  );
}
