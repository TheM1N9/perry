import { Stack } from "expo-router";
import { useEffect } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { PairingFlow, usePairing } from "~/onboarding/flow";
import { Accent, Bar, Page, paper, Primary, Quiet, Reveal, Sub, Title } from "~/onboarding/kit";
import { takeHandedOff, takeLaunchLink } from "~/perry/pair-link";
import { font } from "~/theme";

/**
 * Getting a phone paired: Welcome, No Perry yet, Scan, the typed code, and Confirm, one pushed over the other with the
 * native stack's curve and back gesture. They share one pairing (onboarding/flow.tsx); what covers them all is here:
 * "Update needed", and "Pairing…" for a link or a switch to another Perry, which has no screen of its own to show it.
 *
 * A pairing link opened from the camera app or another app lands on Welcome (/pair?c=…), which starts it.
 */
export default function PairLayout() {
  return (
    <PairingFlow>
      <Handoff />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: paper.paper }, gestureEnabled: true }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="nope" />
        <Stack.Screen name="scan" options={{ contentStyle: { backgroundColor: "#0b0b0c" } }} />
        <Stack.Screen name="code" />
        <Stack.Screen name="confirm" />
      </Stack>
      <Cover />
    </PairingFlow>
  );
}

/** The link the app was opened with is taken once, and a link handed over from the paired app is started. */
function Handoff() {
  const { start } = usePairing();
  useEffect(() => {
    takeLaunchLink();
    const handed = takeHandedOff();
    if (handed) void start(handed, "switch");
  }, [start]);
  return null;
}

/** Over the screens: that Perry or the app is out of date, or "Pairing…" while a link or a switch pairs. */
function Cover() {
  const { problem, busy, via, again, clearProblem } = usePairing();
  if (problem?.status === "outdated") {
    return (
      <View style={{ position: "absolute", inset: 0 }}>
        <Page>
          <Bar style="dark" />
          <View style={{ flex: 1, justifyContent: "center" }}>
            <Reveal><Title>{problem.update === "app" ? "Update the " : "Update "}<Accent>{problem.update === "app" ? "app" : "Perry"}</Accent></Title></Reveal>
            <Reveal delay={70}><Sub>{problem.message}</Sub></Reveal>
            {problem.update === "app" ? null : <Reveal delay={130}><Sub>On your computer, open Perry's dashboard, find Updates in its Settings, and install the update. When Perry is back, try again.</Sub></Reveal>}
          </View>
          <Primary label={busy ? "Checking…" : "Try again"} state={busy ? "busy" : "idle"} onPress={again} />
          <Quiet label="Back" onPress={clearProblem} />
        </Page>
      </View>
    );
  }
  if (busy && via !== "confirm") {
    return (
      <View accessible accessibilityRole="progressbar" accessibilityLabel="Pairing…" style={{ position: "absolute", inset: 0, backgroundColor: paper.paper, alignItems: "center", justifyContent: "center", gap: 12 }}>
        <Bar style="dark" />
        <ActivityIndicator color={paper.ink3} />
        <Text style={[font("regular"), { fontSize: 14, color: paper.ink3 }]}>Pairing…</Text>
      </View>
    );
  }
  return null;
}
