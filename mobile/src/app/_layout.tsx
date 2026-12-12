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
import { useEffect } from "react";
import { AccessibilityInfo, Platform, StyleSheet, useColorScheme, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { OverlayPortalHost } from "~/t3/components/ui/OverlayPortal";
import { PAIRED_MOMENT_MS, showPaired, useHolding, usePairedMoment, useSwitching } from "~/perry/pair-link";
import { PerryProvider, usePerry } from "~/perry/provider";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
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
  const paired = usePairedMoment();
  const colors = useColors();
  // "Paired with …" shows for a moment, then the app's first screen; the timer goes with the moment.
  // The Connect button's tick is that pairing's moment already, so a held pairing drops this one rather than showing two.
  useEffect(() => {
    if (paired === null) return;
    if (holding) {
      showPaired(null);
      return;
    }
    // React Native's live region speaks on Android only; VoiceOver is told here (the moment is the only sign of success before the tabs).
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(`Paired with ${paired}`);
    const timer = setTimeout(() => showPaired(null), PAIRED_MOMENT_MS);
    return () => clearTimeout(timer);
  }, [paired, holding]);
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
      {/* The opaque cover stays under the moment: the moment fades in from nothing, and the swap under it must not show meanwhile. */}
      {switching ? <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}><Loading label="Pairing…" /></View> : null}
      {paired !== null && !holding ? (
        // Reduce Motion, which reanimated reads from the system, skips the fades; the words still show for the moment.
        <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(180)} accessibilityLiveRegion="polite" accessible accessibilityLabel={`Paired with ${paired}`}
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.background, alignItems: "center", justifyContent: "center", gap: 12, paddingHorizontal: 32 }]}>
          <SymbolView name="checkmark.circle.fill" size={56} tintColorClassName="accent-primary-text" type="monochrome" />
          <Text numberOfLines={2} className="text-center text-lg text-foreground">Paired with {paired}</Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
