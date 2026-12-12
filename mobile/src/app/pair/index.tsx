import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { HEADINGS, usePairing } from "~/onboarding/flow";
import { Accent, Bar, Bob, Notification, Page, paper, Primary, Problem, Quiet, Reveal, Sub, Title, WAVE } from "~/onboarding/kit";
import { pairPayload } from "~/perry/pairing";
import { usePerry } from "~/perry/provider";
import { font } from "~/theme";

const SKY = require("../../../assets/onboarding/sky.jpg");
const WAVING = require("../../../assets/onboarding/perry-wave.png");

const teal = (text: string) => <Text style={[font("semibold"), { fontSize: 12.5, color: paper.teal, marginTop: 5 }]}>{text}</Text>;

/**
 * The first screen when unpaired: what the app is for, shown as the notifications it brings. Two ways on: connect to a
 * Perry, or find out how to get one. A pairing link opened from outside lands here too and is started at once.
 */
export default function Welcome() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const { start, problem } = usePairing();
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  const { notice } = usePerry();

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

  return (
    <Page style={{ paddingHorizontal: 0 }}>
      <Bar style="dark" />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { bottom: undefined, height: 360 + insets.top }]}>
        <Image source={SKY} resizeMode="cover" style={StyleSheet.absoluteFill} accessibilityIgnoresInvertColors />
        <View style={[StyleSheet.absoluteFill, { experimental_backgroundImage: `linear-gradient(to bottom, ${paper.paper}00 45%, ${paper.paper})` }]} />
      </View>
      <View style={{ paddingHorizontal: 22, gap: 8, marginTop: 6 }}>
        <Notification title="Perry needs you" body="Send the invoice to Sam?" extra={teal("Approve · Not yet")} delay={500} tilt={-1.5} />
        <Notification title="Meeting notes ready" body="Design review · 4 decisions, 3 to-dos" delay={640} tilt={1.5} inset={24} />
        <Notification title="Reminder" body="Call the dentist before 11" extra={teal("Done · Later")} delay={760} tilt={-1} side="right" inset={14} />
      </View>
      <View style={{ flex: 1, alignItems: "flex-end", justifyContent: "flex-end", paddingHorizontal: 40 }}>
        <Reveal delay={200} rise={reduced ? 0 : 24}>
          <Bob>
            <Image source={WAVING} accessibilityLabel="Perry waving" style={{ width: 118, height: 118 }} />
          </Bob>
        </Reveal>
      </View>
      <View style={{ paddingHorizontal: 22 }}>
        <Reveal delay={WAVE.sub + 10} rise={16}><Title>Perry, in your <Accent>pocket</Accent></Title></Reveal>
        <Reveal delay={WAVE.body + 20}><Sub>Chat with your Perry, answer what he needs, and get reminders wherever you are.</Sub></Reveal>
        {notice ? <View style={{ marginTop: 14 }}><Problem message={notice.message} /></View> : null}
        {problem && problem.status !== "outdated" ? <View style={{ marginTop: 14 }}><Problem message={`${HEADINGS[problem.status]}. ${problem.message}`} /></View> : null}
        <Reveal delay={WAVE.actions + 40} rise={8} style={{ marginTop: 22, gap: 2 }}>
          <Primary label="Connect to my Perry" onPress={() => router.push("/pair/scan")} />
          <Quiet label="I don't have Perry yet" onPress={() => router.push("/pair/nope")} />
        </Reveal>
      </View>
    </Page>
  );
}

