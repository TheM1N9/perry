// The classes T3 Code's kit (src/t3) is styled with; loaded once, before any screen.
import "../../global.css";
// One file per weight: the packages' index would bundle every weight and italic.
import { InterTight_400Regular } from "@expo-google-fonts/inter-tight/400Regular";
import { InterTight_500Medium } from "@expo-google-fonts/inter-tight/500Medium";
import { InterTight_600SemiBold } from "@expo-google-fonts/inter-tight/600SemiBold";
import { InterTight_700Bold } from "@expo-google-fonts/inter-tight/700Bold";
import { JetBrainsMono_400Regular } from "@expo-google-fonts/jetbrains-mono/400Regular";
import { useFonts } from "expo-font";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { StyleSheet, useColorScheme, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { OverlayPortalHost } from "~/t3/components/ui/OverlayPortal";
import { useHolding, useSwitching } from "~/perry/pair-link";
import { PerryProvider, usePerry } from "~/perry/provider";
import { useColors } from "~/theme";
import { Loading } from "~/ui";

export default function RootLayout() {
  const [loaded, failed] = useFonts({ InterTight_400Regular, InterTight_500Medium, InterTight_600SemiBold, InterTight_700Bold, JetBrainsMono_400Regular });
  const colors = useColors();
  const base = useColorScheme() === "dark" ? DarkTheme : DefaultTheme;
  // Without the fonts the system's are used (theme.ts).
  if (!loaded && !failed) return null;
  return (
    // Gestures, the keyboard's position frame by frame, and toasts above every screen, as T3 Code's App.tsx sets them up.
    <GestureHandlerRootView style={styles.root}>
      <KeyboardProvider statusBarTranslucent>
        <ThemeProvider value={{ ...base, colors: { ...base.colors, primary: colors.primary, background: colors.background, card: colors.background, text: colors.foreground, border: colors.border, notification: colors.destructive } }}>
          <PerryProvider>
            <StatusBar style="auto" />
            <Navigation />
          </PerryProvider>
        </ThemeProvider>
        <OverlayPortalHost />
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

/**
 * Pairing (app/pair) until there is a server, the tabs after. Switching to another Perry (src/perry/pair-link.ts), one "Pairing…"
 * covers both swaps, which happen without sliding, until the new pairing's tabs are up.
 */
function Navigation() {
  const { ready, session } = usePerry();
  const switching = useSwitching();
  // A pairing that just worked keeps the pairing screens up a moment, for the Connect button's tick (onboarding/flow.tsx).
  const holding = useHolding();
  const colors = useColors();
  if (!ready) return null;
  const animation = switching ? "none" : undefined;
  return (
    <View style={styles.root}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
        <Stack.Protected guard={session !== null && !holding}>
          <Stack.Screen name="(paired)" options={{ animation }} />
        </Stack.Protected>
        <Stack.Protected guard={session === null || holding}>
          <Stack.Screen name="pair" options={{ animation }} />
        </Stack.Protected>
      </Stack>
      {switching ? <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}><Loading label="Pairing…" /></View> : null}
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
