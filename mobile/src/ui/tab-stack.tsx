/** Each tab's own stack: the native header with its title, and room for the screens that open from it. */
import { Stack } from "expo-router";
import { font, useColors } from "~/theme";

export function TabStack({ title }: { title: string }) {
  const colors = useColors();
  return (
    <Stack screenOptions={{ headerStyle: { backgroundColor: colors.background }, headerTitleStyle: { fontFamily: font("semibold").fontFamily, color: colors.foreground }, headerShadowVisible: false, contentStyle: { backgroundColor: colors.background } }}>
      <Stack.Screen name="index" options={{ title }} />
    </Stack>
  );
}
