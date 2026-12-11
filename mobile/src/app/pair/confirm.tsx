import { IconWifi, IconWorld } from "@tabler/icons-react-native";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Image, Text, View } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { HEADINGS, usePairing } from "~/onboarding/flow";
import { Accent, Bar, Bob, Page, paper, Primary, Problem, Quiet, Reveal, SPRING_OUT, Sub, Title, WAVE } from "~/onboarding/kit";
import { type PairPayload } from "~/perry/pairing";
import { addressKind, computerName, probeAddresses, unencrypted, UNENCRYPTED_WARNING } from "~/perry/server";
import { font } from "~/theme";

const PHONE = require("../../../assets/onboarding/perry-phone.png");

const hostOf = (url: string) => url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^/?#]*@/, "").replace(/[:/?#].*$/, "");

/** Whether the phone gets to Perry away from home at this address: over Tailscale (https or not), or from anywhere. */
const awayWorks = (urls: string[]) => urls.some((url) => {
  const kind = addressKind(url);
  return kind === "Tailscale" || kind === "Anywhere" || (kind === "Internet" && url.startsWith("https:"));
});

/**
 * The last look before pairing: which computer, that the phone gets a key of its own, and where it will work, said
 * honestly from the address. Connect spins, then ticks, in the same button.
 */
export default function Confirm() {
  const router = useRouter();
  const { candidate, busy, phase, via, problem, start } = usePairing();
  const name = useServerName(candidate);
  useEffect(() => { if (!candidate) router.replace("/pair"); }, [candidate, router]);
  if (!candidate) return null;

  const away = awayWorks(candidate.urls);
  const typed = !candidate.serverId && candidate.urls.some(unencrypted);
  const working = busy && via === "confirm";
  return (
    <Page>
      <Bar style="dark" />
      <View style={{ flex: 1, justifyContent: "center" }}>
        <Reveal rise={20} style={{ alignSelf: "center" }}>
          <Bob lift={5}><Image source={PHONE} accessibilityLabel="Perry with a phone" style={{ width: 150, height: 150 }} /></Bob>
        </Reveal>
        <Reveal delay={WAVE.sub} rise={16} style={{ marginTop: 6 }}><Title align="center" size={27}>Connect to Perry on <Accent>{name}?</Accent></Title></Reveal>
        <Reveal delay={WAVE.body}><Sub align="center">This phone gets its own key. Remove it anytime from Settings › Devices.</Sub></Reveal>
        <Reveal delay={WAVE.actions} rise={8} style={{ marginTop: 20, gap: 12 }}>
          <View style={{ borderRadius: 16, backgroundColor: paper.white, borderWidth: 1, borderColor: paper.hair, overflow: "hidden" }}>
            <Row icon={<IconWifi size={19} color={paper.teal} />} label="At home" pill="Works" ok />
            <View style={{ height: 1, backgroundColor: paper.hair, marginLeft: 14 }} />
            <Row icon={<IconWorld size={19} color={away ? paper.teal : paper.amber} />} label="Away from home" pill={away ? "Works" : "Not set up"} ok={away} />
          </View>
          {typed ? <Problem message={UNENCRYPTED_WARNING} /> : null}
          {problem && problem.status !== "outdated" ? <Problem message={`${HEADINGS[problem.status]}. ${problem.message}`} /> : null}
        </Reveal>
      </View>
      <Reveal delay={WAVE.actions + 60} rise={8}>
        <Primary label="Connect" state={working ? phase : "idle"} disabled={busy && !working} onPress={() => void start(candidate, "confirm")} />
        <Quiet label="Cancel" disabled={working} onPress={() => router.back()} />
      </Reveal>
    </Page>
  );
}

/** The computer's name from the code, or what it answers to when asked, or its address. */
function useServerName(candidate: PairPayload | null): string {
  const [asked, setAsked] = useState<string | null>(null);
  useEffect(() => {
    if (!candidate || candidate.name) return;
    const controller = new AbortController();
    void probeAddresses(candidate.urls, { serverId: candidate.serverId, signal: controller.signal }).then((probe) => {
      if (probe.kind === "ok" && probe.version.name) setAsked(computerName(probe.version.name));
    }, () => {});
    return () => controller.abort();
  }, [candidate]);
  if (!candidate) return "";
  return candidate.name ? computerName(candidate.name) : asked ?? (hostOf(candidate.urls[0] ?? "") || "your computer");
}

function Row({ icon, label, pill, ok }: { icon: ReactNode; label: string; pill: string; ok: boolean }) {
  return (
    <View accessible accessibilityLabel={`${label}: ${pill}`} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 14 }}>
      {icon}
      <Text style={[font("medium"), { flex: 1, fontSize: 15, color: paper.ink }]}>{label}</Text>
      <Pill text={pill} ok={ok} />
    </View>
  );
}

function Pill({ text, ok }: { text: string; ok: boolean }) {
  const reduced = useReducedMotion();
  const pop = useMemo(() => ({ from: { opacity: 0, transform: [{ scale: reduced ? 1 : 0.7 }] }, to: { opacity: 1, transform: [{ scale: 1 }] } }), [reduced]);
  return (
    <Animated.View style={{ borderRadius: 99, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: ok ? paper.tealSoft : paper.amberSoft,
      animationName: pop, animationDuration: 380, animationDelay: 420, animationTimingFunction: SPRING_OUT, animationFillMode: "both" }}>
      <Text style={[font("semibold"), { fontSize: 12, color: ok ? paper.tealInk : paper.amber }]}>{text}</Text>
    </Animated.View>
  );
}
