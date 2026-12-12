import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { useIsFocused, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { HEADINGS, usePairing } from "~/onboarding/flow";
import { Bar, paper, Press, Problem, SPRING_OUT, Tick } from "~/onboarding/kit";
import { parsePairLink } from "~/perry/pairing";
import { computerName } from "~/perry/server";
import { font } from "~/theme";
import { haptic } from "~/ui/haptic";

const RETICLE = 200;
/** The read is held this long, the corners snapped in and the pill up, before Confirm. */
const FOUND_MS = 1000;
/** A QR code that isn't Perry's is said so, and the camera reads again after this. */
const RETRY_MS = 2200;
const CORNER = 34;
const dark = "#0b0b0c";

const hostOf = (url: string) => url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^/?#]*@/, "").replace(/[:/?#].*$/, "");

/**
 * The camera, straight away and full screen. The corners breathe while it looks; on a read they snap in around the code,
 * turn teal, and the phone taps lightly. A pill names the computer, then Confirm.
 */
export default function Scan() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const reduced = useReducedMotion();
  const { setCandidate, problem, clearProblem, fail } = usePairing();
  const [permission, request] = useCameraPermissions();
  const [found, setFound] = useState<string | null>(null);
  const done = useRef(false);
  /** The wait before Confirm, and the wait before a code that wasn't Perry's can be read again: one of each at most. */
  const going = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const retrying = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Back from Confirm: scan again.
  useEffect(() => {
    if (!focused) return;
    done.current = false;
    setFound(null);
  }, [focused]);
  useEffect(() => () => { clearTimeout(going.current); clearTimeout(retrying.current); }, []);

  // The camera is asked for here, once, when this screen opens and it hasn't been asked before.
  const asked = useRef(false);
  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain && !asked.current) {
      asked.current = true;
      void request();
    }
  }, [permission, request]);

  const read = useCallback(({ data }: Pick<BarcodeScanningResult, "data">) => {
    // The camera reports the same code many times a second.
    if (done.current) return;
    done.current = true;
    const payload = parsePairLink(data);
    if (!payload || payload instanceof Error) {
      fail(payload?.message ?? "That QR code isn't a Perry pairing code. Scan the one in Perry's Settings → Devices.");
      clearTimeout(retrying.current);
      retrying.current = setTimeout(() => { done.current = false; }, RETRY_MS);
      return;
    }
    clearProblem();
    haptic.light();
    setCandidate(payload);
    setFound(payload.name ? computerName(payload.name) : hostOf(payload.urls[0] ?? ""));
    clearTimeout(going.current);
    going.current = setTimeout(() => router.push("/pair/confirm"), FOUND_MS);
  }, [fail, clearProblem, setCandidate, router]);

  const granted = permission?.granted === true;
  const blocked = permission !== null && !permission.granted && !permission.canAskAgain;
  const live = granted && focused;

  return (
    <View style={{ flex: 1, backgroundColor: dark }}>
      <Bar style="light" />
      {live ? <CameraView active facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={read} style={StyleSheet.absoluteFill} /> : null}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(11,11,12,0.35)" }]} />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { justifyContent: "center", alignItems: "center", paddingBottom: 90 }]}><Reticle found={found !== null} still={reduced || !focused} /></View>

      <View style={{ flex: 1, paddingTop: insets.top + 8, paddingBottom: Math.max(insets.bottom, 16) + 8, paddingHorizontal: 22 }}>
        <View style={{ flex: 1 }} />
        <View style={{ alignItems: "center", gap: 6 }}>
          <Text accessibilityRole="header" style={[font("medium"), { fontSize: 24, letterSpacing: -0.48, color: paper.white, textAlign: "center" }]}>Scan the code on your computer</Text>
          <Text style={[font("regular"), { fontSize: 13.5, lineHeight: 19, color: "#c9c4ba", textAlign: "center" }]}>It's on the last setup step, or in Settings › Devices</Text>
        </View>
        <View style={{ minHeight: 62, justifyContent: "center", alignItems: "center", marginVertical: 8 }}>
          {found !== null ? <FoundPill name={found} /> : null}
          {found === null && problem && problem.status !== "outdated" ? <Problem dark message={`${HEADINGS[problem.status]}. ${problem.message}`} /> : null}
          {found === null && !problem && blocked ? <Text style={[font("medium"), styles.note]}>Perry needs the camera to scan the pairing code. You can type the code instead.</Text> : null}
        </View>
        <View style={{ gap: 6 }}>
          {blocked ? <Action label="Open Settings" onPress={() => void Linking.openSettings()} /> : null}
          {permission && !granted && !blocked ? <Action label="Allow the camera" onPress={() => void request()} /> : null}
          <Action label="Enter code instead" onPress={() => router.push("/pair/code")} />
          <Press label="Back" onPress={() => router.back()} style={{ height: 44, alignItems: "center", justifyContent: "center" }}>
            <Text style={[font("medium"), { fontSize: 15.5, color: "#c9c4ba" }]}>Back</Text>
          </Press>
        </View>
      </View>
    </View>
  );
}

function Action({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Press label={label} onPress={onPress} style={{ height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.14)" }}>
      <Text style={[font("semibold"), { fontSize: 15.5, color: paper.white }]}>{label}</Text>
    </Press>
  );
}

/** Four corners that breathe while the camera looks, and snap in, teal, on a read. */
function Reticle({ found, still }: { found: boolean; still: boolean }) {
  const breathe = useMemo(() => ({ from: { transform: [{ scale: 1 }] }, to: { transform: [{ scale: 1.045 }] } }), []);
  const color = found ? paper.teal : "rgba(255,255,255,0.9)";
  const corner = (name: "tl" | "tr" | "bl" | "br") => {
    const top = name[0] === "t", left = name[1] === "l";
    return (
      <Animated.View key={name} style={{
        position: "absolute", width: CORNER, height: CORNER, [top ? "top" : "bottom"]: 0, [left ? "left" : "right"]: 0,
        borderColor: color, borderTopWidth: top ? 4 : 0, borderBottomWidth: top ? 0 : 4, borderLeftWidth: left ? 4 : 0, borderRightWidth: left ? 0 : 4,
        borderTopLeftRadius: top && left ? 30 : 0, borderTopRightRadius: top && !left ? 30 : 0, borderBottomLeftRadius: !top && left ? 30 : 0, borderBottomRightRadius: !top && !left ? 30 : 0,
        transitionProperty: "borderColor", transitionDuration: 200,
      }} />
    );
  };
  return (
    // Snapping in is the outer scale; breathing is the inner one, so neither cancels the other.
    <Animated.View style={{ width: RETICLE, height: RETICLE, transform: [{ scale: found ? 0.88 : 1 }], transitionProperty: "transform", transitionDuration: 340, transitionTimingFunction: SPRING_OUT }}>
      <Animated.View style={[{ flex: 1 }, found || still ? null : { animationName: breathe, animationDuration: 2200, animationIterationCount: "infinite", animationDirection: "alternate", animationTimingFunction: "ease-in-out" }]}>
        {(["tl", "tr", "bl", "br"] as const).map(corner)}
      </Animated.View>
    </Animated.View>
  );
}

/** "Found Perry on Studio Mac", popping in. */
function FoundPill({ name }: { name: string }) {
  const reduced = useReducedMotion();
  const pop = useMemo(() => ({ from: { opacity: 0, transform: [{ scale: reduced ? 1 : 0.8 }] }, to: { opacity: 1, transform: [{ scale: 1 }] } }), [reduced]);
  return (
    <Animated.View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 7, paddingVertical: 10, paddingHorizontal: 15, borderRadius: 99, backgroundColor: "rgba(255,255,255,0.92)",
      animationName: pop, animationDuration: 380, animationTimingFunction: SPRING_OUT, animationFillMode: "both" }}>
      <Tick size={14} color={paper.teal} />
      <Text style={[font("semibold"), { fontSize: 13.5, color: paper.ink }]}>Found Perry on {name}</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({ note: { fontSize: 13.5, lineHeight: 19, color: "#c9c4ba", textAlign: "center" } });
