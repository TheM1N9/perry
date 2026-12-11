import { useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Linking, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { handingOff, setSwitching, takeHandedOff, takeLaunchLink } from "~/perry/pair-link";
import { parsePairLink, pairPayload, plainCode, shownCode, type PairPayload } from "~/perry/pairing";
import { PairError, usePerry } from "~/perry/provider";
import { serverUrl, unencrypted, UNENCRYPTED_WARNING } from "~/perry/server";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { Button } from "~/t3/components/ui/Button";
import { PairingInputRow, PairingScanCard } from "~/t3/features/connection/PairingScanCard";
import { Loading, Notice, Button as SmallButton } from "~/ui";
import { haptic } from "~/ui/haptic";

const HEADINGS = { offline: "Can't connect", restarting: "Perry is restarting", unauthorized: "Wrong Perry", outdated: "Update needed", code: "That code didn't work" };
const CODE_LENGTH = 8;
type Via = "typed" | "scan" | "switch";

/**
 * Pairing: scan the QR code from Perry's Settings → Devices, open its link, or
 * type the code and Perry's address. Each way ends in the same pair(). A link
 * opened while already paired is asked about first (src/perry/pair-link-sheet.tsx).
 *
 * Laid out as T3 Code's new-connection screen (ConnectionsNewRouteScreen): a large title, the scan card the camera
 * opens in, the code and address as rows of one grouped card, and Pair full width under them.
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
          haptic.success();
          waiting.current = null;
          return;
        } catch (error) {
          haptic.error();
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

  /** A code, or a whole pairing link pasted: the field is long enough for one with every address, or its end (the server id) is cut off. */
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
      <Frame insets={insets} title={problem.update === "app" ? "Update the app" : "Update Perry"}>
        <View className="gap-2">
          <Text className="text-base text-foreground">{problem.message}</Text>
          {problem.update === "app" ? null : <Text className="text-sm text-foreground-muted">On your computer, open Perry's dashboard, find Updates in its Settings, and install the update. When Perry is back, try again.</Text>}
        </View>
        <View className="gap-3">
          <Button fullWidth tone="primary" label={busy ? "Checking…" : "Try again"} loading={busy} onPress={() => { if (last.current) void start(last.current.payload, last.current.how); else setProblem(null); }} />
          <Button fullWidth tone="outline" label="Back" onPress={() => setProblem(null)} />
        </View>
      </Frame>
    );
  }

  // Pair chosen for another Perry in the paired app: one "Pairing…" over the screen until the new pairing shows,
  // rather than a form nobody asked for.
  if (busy && via === "switch") return <Frame insets={insets}><Loading label="Pairing…" /></Frame>;

  const ready = Boolean(url) && plainCode(code).length === CODE_LENGTH;
  return (
    <Frame insets={insets} title="Pair with Perry">
      <Text className="-mt-4 text-base text-foreground-muted">On your computer, open Perry's Settings → Devices and make a pairing code. Then scan it here, or type it with Perry's address.</Text>
      {notice ? <Notice message={notice.message} /> : null}
      {problem ? <Notice message={`${HEADINGS[problem.status]}. ${problem.message}`} /> : null}
      <Scanner scanning={scanning} busyLabel={busy && via !== "typed" ? "Pairing…" : undefined} disabled={busy && via === "typed"}
        onScan={() => { setProblem(null); setScanning(true); }} onScanned={scanned} onCancel={() => setScanning(false)} />
      <View className="gap-2">
        <Text accessibilityRole="header" className="px-4 text-sm font-t3-medium text-foreground-muted">Or type it</Text>
        <View className="overflow-hidden rounded-[26px] border-continuous bg-grouped-card">
          <PairingInputRow label="Code" accessibilityLabel="Pairing code" value={code} onChangeText={typed} placeholder="XXXX-XXXX" autoCapitalize="characters" returnKeyType="next" maxLength={4000} />
          <View className="ml-4 border-t border-border-subtle" />
          <PairingInputRow label="Address" accessibilityLabel="Perry's address" value={address} onChangeText={setAddress} placeholder="https://my-computer.tailnet.ts.net" keyboardType="url" textContentType="URL" returnKeyType="go" onSubmitEditing={submit} />
        </View>
        <Text className="px-4 text-sm leading-normal text-foreground-muted">Codes work once, for 10 minutes. Perry gives this phone a key of its own, which you can remove in Settings → Devices.</Text>
      </View>
      {url && unencrypted(url) ? <Notice message={UNENCRYPTED_WARNING} /> : null}
      <Button fullWidth tone="primary" label={busy && via === "typed" ? "Pairing…" : "Pair"} loading={busy && via === "typed"} disabled={!ready || (busy && via !== "typed")} onPress={submit} />
    </Frame>
  );
}

/** The page under no bar: T3's large title at the top left, then what it holds. */
function Frame({ insets, title, children }: { insets: { top: number; bottom: number; left: number; right: number }; title?: string; children: ReactNode }) {
  return (
    <View className="flex-1 bg-screen" style={{ paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }}>
      <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets showsVerticalScrollIndicator={false} className="flex-1"
        contentContainerClassName="w-full max-w-[640px] grow gap-6 self-center px-4 pt-4" contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}>
        {title ? <Text accessibilityRole="header" className="px-2 font-t3-bold text-foreground" style={{ fontSize: 30, letterSpacing: -0.5 }}>{title}</Text> : null}
        {children}
      </ScrollView>
    </View>
  );
}

/**
 * T3's scan card; tapped, the camera opens in it and reads QR codes only, until one is read or it is cancelled. Without
 * the camera, what to do about it in its place.
 */
function Scanner({ scanning, busyLabel, disabled, onScan, onScanned, onCancel }: {
  scanning: boolean; busyLabel?: string; disabled: boolean; onScan: () => void; onScanned: (data: string) => void; onCancel: () => void;
}) {
  const [permission, request] = useCameraPermissions();
  const done = useRef(false);
  useEffect(() => { if (scanning) done.current = false; }, [scanning]);
  const read = useCallback(({ data }: Pick<BarcodeScanningResult, "data">) => {
    // The camera reports the same code many times a second.
    if (done.current) return;
    done.current = true;
    haptic.select();
    onScanned(data);
  }, [onScanned]);

  if (scanning && permission && !permission.granted) {
    return (
      <Notice tone="quiet" message="Perry needs the camera to scan the pairing code. You can type the code instead.">
        {permission.canAskAgain
          ? <SmallButton label="Allow the camera" onPress={() => void request()} />
          : <SmallButton label="Open Settings" onPress={() => void Linking.openSettings()} />}
        <SmallButton variant="secondary" label="Cancel" onPress={onCancel} />
      </Notice>
    );
  }
  const live = scanning && permission?.granted === true;
  return (
    <View className="gap-3">
      <PairingScanCard cameraActive={live} onScan={read} onScanPress={onScan} label="Scan the QR code" busyLabel={busyLabel} disabled={disabled}
        hint="Scan the code from Perry's Settings → Devices" />
      {live ? <Button fullWidth tone="outline" label="Cancel" onPress={onCancel} /> : null}
    </View>
  );
}
