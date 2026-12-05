/** Each tab's own stack: the native header with its title, and room for the screens that open from it. */
import { Stack } from "expo-router";
import type { ComponentProps } from "react";
import { font, useColors } from "~/theme";

type ScreenOptions = NonNullable<ComponentProps<typeof Stack.Screen>["options"]>;

/** `options`: more of the tab's own header, such as Chats' Settings button. */
export function TabStack({ title, options }: { title: string; options?: Exclude<ScreenOptions, (...args: never[]) => unknown> }) {
  const colors = useColors();
  return (
    <Stack screenOptions={{ headerStyle: { backgroundColor: colors.background }, headerTitleStyle: { fontFamily: font("semibold").fontFamily, color: colors.foreground }, headerShadowVisible: false, contentStyle: { backgroundColor: colors.background } }}>
      <Stack.Screen name="index" options={{ title, ...options }} />
    </Stack>
  );
}
