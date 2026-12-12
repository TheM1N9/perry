import { useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { HEADINGS, usePairing } from "~/onboarding/flow";
import { Accent, Bar, paper, Press, Primary, Problem, Reveal, Sky, Sub, Title, WAVE } from "~/onboarding/kit";
import { parsePairLink, plainCode, shownCode } from "~/perry/pairing";
import { usePerry } from "~/perry/provider";
import { serverUrl, unencrypted, UNENCRYPTED_WARNING } from "~/perry/server";
import { font } from "~/theme";

const CODE_LENGTH = 8;

/** The pairing code and Perry's address, typed, for a phone that can't scan: on to Confirm like a scan. */
export default function Code() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { notice } = usePerry();
  const { setCandidate, problem, clearProblem } = usePairing();
  const [code, setCode] = useState("");
  const [address, setAddress] = useState(notice?.url ?? "");
  const url = serverUrl(address);
  const ready = Boolean(url) && plainCode(code).length === CODE_LENGTH;

  /** A code, or a whole pairing link pasted: the field is long enough for one with every address, or its end (the server id) is cut off. */
  const typed = (text: string) => {
    const link = /^perry:\/\//i.test(text.trim()) ? parsePairLink(text) : null;
    if (link && !(link instanceof Error)) {
      clearProblem();
      setCandidate(link);
      router.push("/pair/confirm");
      return;
    }
    setCode(shownCode(text));
  };

  const next = () => {
    if (!ready || !url) return;
    clearProblem();
    setCandidate({ code, urls: [url] });
    router.push("/pair/confirm");
  };

  return (
    <View style={{ flex: 1, backgroundColor: paper.paper, paddingTop: insets.top + 8 }}>
      <Bar style="dark" />
      <Sky height={insets.top + 110} />
      <View style={{ paddingHorizontal: 22 }}>
        <Press label="Back" onPress={() => router.back()} hitSlop={12} style={{ height: 44, justifyContent: "center", alignSelf: "flex-start" }}>
          <Text style={[font("medium"), { fontSize: 15.5, color: paper.ink3 }]}>‹ Back</Text>
        </Press>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 22, paddingBottom: Math.max(insets.bottom, 16) + 16, flexGrow: 1 }}>
        <Reveal rise={16}><Title>Type the <Accent>code</Accent></Title></Reveal>
        <Reveal delay={WAVE.sub}><Sub>On your computer, open Perry's Settings → Devices and make a pairing code. Then type it here with Perry's address.</Sub></Reveal>
        <Reveal delay={WAVE.body} rise={8} style={{ marginTop: 20, gap: 14 }}>
          <View style={{ borderRadius: 16, backgroundColor: "rgba(255,255,255,0.7)", borderWidth: 1, borderColor: paper.hair, overflow: "hidden" }}>
            <Field label="Code" value={code} onChangeText={typed} placeholder="XXXX-XXXX" autoCapitalize="characters" returnKeyType="next" maxLength={4000} accessibilityLabel="Pairing code" />
            <View style={{ height: 1, backgroundColor: paper.hair, marginLeft: 16 }} />
            <Field label="Address" value={address} onChangeText={setAddress} placeholder="https://my-computer.tailnet.ts.net" keyboardType="url" textContentType="URL" returnKeyType="go" onSubmitEditing={next} accessibilityLabel="Perry's address" />
          </View>
          <Text style={[font("regular"), { fontSize: 13, lineHeight: 18, color: paper.ink3, paddingHorizontal: 4 }]}>Codes work once, for 10 minutes. Perry gives this phone a key of its own, which you can remove in Settings → Devices.</Text>
          {url && unencrypted(url) ? <Problem message={UNENCRYPTED_WARNING} /> : null}
          {problem && problem.status !== "outdated" ? <Problem message={`${HEADINGS[problem.status]}. ${problem.message}`} /> : null}
        </Reveal>
        <View style={{ flex: 1, minHeight: 20 }} />
        <Reveal delay={WAVE.actions} rise={8}><Primary label="Continue" disabled={!ready} onPress={next} /></Reveal>
      </ScrollView>
    </View>
  );
}

function Field({ label, accessibilityLabel, ...input }: { label: string; accessibilityLabel: string } & React.ComponentProps<typeof TextInput>) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 54, paddingHorizontal: 16, gap: 12 }}>
      <Text style={[font("medium"), { width: 64, fontSize: 14.5, color: paper.ink3 }]}>{label}</Text>
      <TextInput accessibilityLabel={accessibilityLabel} autoCorrect={false} spellCheck={false} placeholderTextColor="#b8b3a8" selectionColor={paper.teal}
        style={[font("medium"), { flex: 1, fontSize: 16, color: paper.ink, paddingVertical: 12 }]} {...input} />
    </View>
  );
}
