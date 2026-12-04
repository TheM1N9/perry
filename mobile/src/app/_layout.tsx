// One file per weight: the packages' index would bundle every weight and italic.
import { InterTight_400Regular } from "@expo-google-fonts/inter-tight/400Regular";
import { InterTight_500Medium } from "@expo-google-fonts/inter-tight/500Medium";
import { InterTight_600SemiBold } from "@expo-google-fonts/inter-tight/600SemiBold";
import { JetBrainsMono_400Regular } from "@expo-google-fonts/jetbrains-mono/400Regular";
import { useFonts } from "expo-font";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useColorScheme, View } from "react-native";
import { PerryProvider, usePerry } from "~/perry/provider";
import { useColors } from "~/theme";
import { Loading } from "~/ui";

export default function RootLayout() {
  const [loaded, failed] = useFonts({ InterTight_400Regular, InterTight_500Medium, InterTight_600SemiBold, JetBrainsMono_400Regular });
  const colors = useColors();
  const base = useColorScheme() === "dark" ? DarkTheme : DefaultTheme;
  // Without the fonts the system's are used (theme.ts).
  if (!loaded && !failed) return null;
  return (
    <ThemeProvider value={{ ...base, colors: { ...base.colors, primary: colors.primary, background: colors.background, card: colors.background, text: colors.foreground, border: colors.border, notification: colors.destructive } }}>
      <PerryProvider>
        <StatusBar style="auto" />
        <Navigation />
      </PerryProvider>
    </ThemeProvider>
  );
}

/** Pairing until there is a server, the tabs after. */
function Navigation() {
  const { ready, session } = usePerry();
  const colors = useColors();
  if (!ready) return <View style={{ flex: 1, backgroundColor: colors.background }}><Loading label="Opening Perry" /></View>;
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
      <Stack.Protected guard={session !== null}>
        <Stack.Screen name="(tabs)" />
      </Stack.Protected>
      <Stack.Protected guard={session === null}>
        <Stack.Screen name="pair" />
      </Stack.Protected>
    </Stack>
  );
}
