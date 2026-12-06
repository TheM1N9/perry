import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { handingOff, setSwitching, takeHandedOff, takeLaunchLink } from "~/perry/pair-link";
import { parsePairLink, pairPayload, plainCode, shownCode, type PairPayload } from "~/perry/pairing";
import { PairError, usePerry } from "~/perry/provider";
import { serverUrl, unencrypted, UNENCRYPTED_WARNING } from "~/perry/server";
import { radius, space, useColors } from "~/theme";
import { Button, Field, Loading, Notice, Screen, Text } from "~/ui";

const HEADINGS = { offline: "Can't connect", restarting: "Perry is restarting", unauthorized: "Wrong Perry", outdated: "Update needed", code: "That code didn't work" };
const CODE_LENGTH = 8;
type Via = "typed" | "scan" | "switch";

/**
 * Pairing: scan the QR code from Perry's Settings → Devices, open its link, or
 * type the code and Perry's address. Each way ends in the same pair(). A link
 * opened while already paired is asked about first (src/perry/pair-link-sheet.tsx).
 */
export default function Pair() {
  const { pair, notice } = usePerry();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams();
  const [scanning, setScanning] = useState(false);
  const [code, setCode] = useState("");
  const [address, setAddress] = useState(notice?.url ?? "");
  // Pair chosen for another Perry in the paired app: busy from the first frame, so the form never shows first.
  const [busy, setBusy] = useState(handingOff);
  /** How the running pairing began: the Pair button (typed), a scan or a link, or Pair chosen for another Perry in the paired app. */
  const [via, setVia] = useState<Via>(() => handingOff() ? "switch" : "scan");
  const [problem, setProblem] = useState<PairError | null>(null);
  /** The last pairing tried and how it began, for Try again. */
  const last = useRef<{ payload: PairPayload; how: Via } | null>(null);
  const url = serverUrl(address);

  // One pairing at a time: two redeems from this install would revoke each other's key on the server, and
  // the slower answer could leave the phone holding the revoked one. A link or scan that arrives meanwhile
  // waits, the newest one only, and is tried if the running one fails.
  const running = useRef(false);
  const waiting = useRef<PairPayload | Error | null>(null);
  const start = useCallback(async (first: PairPayload | Error, how: Via = "scan") => {
    if (running.current) {
      waiting.current = first;
      return;
    }
    running.current = true;
    const next = () => { const payload = waiting.current; waiting.current = null; return payload; };
    // A bad link that waited behind a failed pairing doesn't hide why that pairing failed.
    let failed = false;
    try {
      for (let payload: PairPayload | Error | null = first; payload; payload = next()) {
        setScanning(false);
        if (payload instanceof Error) {
          if (!failed) setProblem(new PairError(payload.message, "code"));
          continue;
        }
        const began = payload === first ? how : "scan";
        last.current = { payload, how: began };
        setVia(began);
        // A switch to another Perry is covered by one "Pairing…" until its tabs are up (src/perry/pair-link.ts).
        if (began === "switch") setSwitching(true);
        setBusy(true);
        setProblem(null);
        try {
          await pair(payload);
          waiting.current = null;
          return;
        } catch (error) {
          setProblem(error instanceof PairError ? error : new PairError(error instanceof Error ? error.message : String(error), "offline"));
          setBusy(false);
          setSwitching(false);
          failed = true;
        }
      }
    } finally {
      running.current = false;
    }
  }, [pair]);

  // The link the app was opened with arrives as this screen's parameters, so the paired app doesn't ask about it
  // later; another Perry's link, once Pair was chosen in the paired app, is handed here (src/perry/pair-link.ts).
  useEffect(() => {
    takeLaunchLink();
    const handed = takeHandedOff();
    if (handed) void start(handed, "switch");
  }, [start]);

  // perry://pair?… opened from the camera app or another app lands here with its fields as parameters.
  // Once per link: a second, different link opened while this screen is up is taken too.
  const linked = useRef<string | null>(null);
  useEffect(() => {
    if (params.c === undefined) return;
    const link = JSON.stringify([params.c, params.u, params.s]);
    if (linked.current === link) return;
    linked.current = link;
    void start(pairPayload(params));
  }, [params, start]);

  /** The scanner's handler; a pasted link takes the same way. */
  const scanned = useCallback((data: string) => {
    const payload = parsePairLink(data);
    void start(payload ?? new Error("That QR code isn't a Perry pairing code. Scan the one in Perry's Settings → Devices."));
  }, [start]);

  const typed = (text: string) => {
    if (/^perry:\/\//i.test(text.trim())) return scanned(text);
    setCode(shownCode(text));
  };

  const submit = () => {
    if (!url || plainCode(code).length !== CODE_LENGTH || busy) return;
    void start({ code, urls: [url] }, "typed");
  };

  if (problem?.status === "outdated") {
    return (
      <Frame insets={insets}>
        <View style={{ gap: space[2] }}>
          <Text variant="title">{problem.update === "app" ? "Update the app" : "Update Perry"}</Text>
          <Text>{problem.message}</Text>
          {problem.update === "app" ? null : <Text variant="muted">On your computer, open Perry's dashboard, find Updates in its Settings, and install the update. When Perry is back, try again.</Text>}
        </View>
        <Button label={busy ? "Checking…" : "Try again"} busy={busy} onPress={() => { if (last.current) void start(last.current.payload, last.current.how); else setProblem(null); }} />
        <Button variant="secondary" label="Back" onPress={() => setProblem(null)} />
      </Frame>
    );
  }

  // Pair chosen for another Perry in the paired app: one "Pairing…" over the screen until the new pairing shows,
  // rather than a form nobody asked for.
  if (busy && via === "switch") return <Frame insets={insets}><Loading label="Pairing…" /></Frame>;

  return (
    <Frame insets={insets}>
      <View style={{ gap: space[2] }}>
        <Text variant="title">Pair with Perry</Text>
        <Text variant="muted">On your computer, open Perry's Settings → Devices and make a pairing code. Then scan it here, or type it with Perry's address.</Text>
      </View>
      {notice ? <Notice message={notice.message} /> : null}
      {problem ? <Notice message={`${HEADINGS[problem.status]}. ${problem.message}`} /> : null}
      {scanning ? <Scanner onScanned={scanned} onCancel={() => setScanning(false)} /> : (
        <Button label={busy && via !== "typed" ? "Pairing…" : "Scan the QR code"} busy={busy && via !== "typed"} disabled={busy && via === "typed"} onPress={() => { setProblem(null); setScanning(true); }} />
      )}
      <View style={{ gap: space[4] }}>
        <Text variant="heading">Or type it</Text>
        <Field label="Pairing code" value={code} onChangeText={typed} placeholder="XXXX-XXXX" autoCapitalize="characters" returnKeyType="next" maxLength={200} />
        <Field label="Perry's address" value={address} onChangeText={setAddress} placeholder="https://my-computer.tailnet.ts.net" keyboardType="url" textContentType="URL" returnKeyType="go" onSubmitEditing={submit} />
      </View>
      {url && unencrypted(url) ? <Notice message={UNENCRYPTED_WARNING} /> : null}
      <Button variant="secondary" label={busy && via === "typed" ? "Pairing…" : "Pair"} busy={busy && via === "typed"} disabled={!url || plainCode(code).length !== CODE_LENGTH || (busy && via !== "typed")} onPress={submit} />
      <Text variant="muted">Codes work once, for 10 minutes. Perry gives this phone a key of its own, which you can remove in Settings → Devices.</Text>
    </Frame>
  );
}

function Frame({ insets, children }: { insets: { top: number; bottom: number; left: number; right: number }; children: ReactNode }) {
  return (
    <View style={{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
      <Screen banner={false}>{children}</Screen>
    </View>
  );
}

/** The camera, reading QR codes only, until one is read or it is cancelled. */
function Scanner({ onScanned, onCancel }: { onScanned: (data: string) => void; onCancel: () => void }) {
  const colors = useColors();
  const [permission, request] = useCameraPermissions();
  const done = useRef(false);
  const read = useCallback(({ data }: BarcodeScanningResult) => {
    // The camera reports the same code many times a second.
    if (done.current) return;
    done.current = true;
    onScanned(data);
  }, [onScanned]);

  if (!permission) return null;
  if (!permission.granted) {
    return (
      <Notice tone="quiet" message="Perry needs the camera to scan the pairing code. You can type the code instead.">
        {permission.canAskAgain
          ? <Button label="Allow the camera" onPress={() => void request()} />
          : <Button label="Open Settings" onPress={() => void Linking.openSettings()} />}
        <Button variant="secondary" label="Cancel" onPress={onCancel} />
      </Notice>
    );
  }
  return (
    <View style={{ gap: space[2] }}>
      <View style={[styles.camera, { borderColor: colors.border }]}>
        <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={read} />
      </View>
      <Button variant="secondary" label="Cancel" onPress={onCancel} />
    </View>
  );
}

const styles = StyleSheet.create({
  camera: { aspectRatio: 1, width: "100%", overflow: "hidden", borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth },
});
