import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Image, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { HEADINGS, usePairing } from "~/onboarding/flow";
import { Accent, Bar, Ground, Notification, Page, paper, Primary, Problem, Quiet, Reveal, Sub, Title, Wave, WAVE } from "~/onboarding/kit";
import { pairPayload } from "~/perry/pairing";
import { usePerry } from "~/perry/provider";
import { font } from "~/theme";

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
  const { height: screen } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // Where the words start: the sky fades into paper by there, so Perry stands where the photo ends.
  const [words, setWords] = useState(0);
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
    <Page sky={(words > 0 ? words : Math.round(screen * 0.66)) - insets.top} style={{ paddingHorizontal: 0 }}>
      <Bar style="dark" />
      <View style={{ paddingHorizontal: 22, gap: 8, marginTop: 6 }}>
        <Notification title="Perry needs you" body="Send the invoice to Sam?" extra={teal("Approve · Not yet")} delay={500} tilt={-1.5} />
        <Notification title="Meeting notes ready" body="Design review · 4 decisions, 3 to-dos" delay={640} tilt={1.5} inset={24} />
        <Notification title="Reminder" body="Call the dentist before 11" extra={teal("Done · Later")} delay={760} tilt={-1} side="right" inset={14} />
      </View>
      {/* What is left of the screen goes above Perry, so he stands on the words and the actions stay low, near the thumb. */}
      <View style={{ flex: 1, minHeight: 90, marginTop: 10, marginBottom: 22, alignItems: "center", justifyContent: "flex-end" }}>
        <View style={{ height: 262, maxHeight: "100%", alignItems: "center", justifyContent: "flex-end" }}>
          <View pointerEvents="none" style={{ position: "absolute", bottom: -9 }}><Ground width={170} /></View>
          <Reveal delay={200} rise={24} style={{ flex: 1, aspectRatio: 1 }}>
            <Wave style={{ flex: 1 }}>
              <Image source={WAVING} resizeMode="contain" accessibilityLabel="Perry waving" style={{ flex: 1, width: "100%" }} />
            </Wave>
          </Reveal>
        </View>
      </View>
      <View onLayout={(event) => setWords(Math.round(event.nativeEvent.layout.y))} style={{ paddingHorizontal: 22 }}>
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

