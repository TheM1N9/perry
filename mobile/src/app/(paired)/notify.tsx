import { useRouter } from "expo-router";
import { useState } from "react";
import { Image, Text, View } from "react-native";
import { Accent, Bar, Bob, Notification, Page, paper, Primary, Quiet, Reveal, Sub, Title, WAVE } from "~/onboarding/kit";
import { usePush } from "~/push/push";
import { font } from "~/theme";

const KEY = require("../../../assets/onboarding/perry-key.png");

const Chip = ({ text, dark }: { text: string; dark?: boolean }) => (
  <View style={{ borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: dark ? paper.ink : "rgba(0,0,0,0.06)" }}>
    <Text style={[font("semibold"), { fontSize: 11.5, color: dark ? paper.white : paper.ink }]}>{text}</Text>
  </View>
);

/**
 * Shown once, right after pairing and before the phone is asked: what the notifications are, drawn as the real ones are,
 * so the system's question that follows "Turn on notifications" makes sense. Not now goes straight on.
 */
export default function Notify() {
  const router = useRouter();
  const { turnOn } = usePush();
  const [asking, setAsking] = useState(false);
  const done = () => { if (router.canGoBack()) router.back(); else router.replace("/"); };
  const on = () => {
    setAsking(true);
    void turnOn().catch(() => {}).finally(done);
  };
  return (
    <Page>
      <Bar style="dark" />
      <View style={{ gap: 9, marginTop: 20 }}>
        <Notification title="Perry needs you" body={"Run “git push” in perry?"} delay={350} extra={<View style={{ flexDirection: "row", gap: 6, marginTop: 6 }}><Chip dark text="Approve" /><Chip text="Deny" /></View>} />
        <Notification title="Reply ready" body="Here's the trip plan for Lisbon…" delay={520} inset={14} />
      </View>
      <View style={{ alignSelf: "center", marginTop: 18 }}>
        <Reveal delay={150} rise={24}><Bob><Image source={KEY} accessibilityLabel="Perry with a key" style={{ width: 120, height: 120 }} /></Bob></Reveal>
      </View>
      <View style={{ flex: 1, justifyContent: "flex-end" }}>
        <Reveal delay={WAVE.sub} rise={16}><Title>Know when Perry <Accent>needs you</Accent></Title></Reveal>
        <Reveal delay={WAVE.body}><Sub>Approve from the lock screen, and hear when a reply, a reminder or your notes are ready.</Sub></Reveal>
      </View>
      <Reveal delay={WAVE.actions + 20} rise={8} style={{ marginTop: 20 }}>
        <Primary label="Turn on notifications" state={asking ? "busy" : "idle"} onPress={on} />
        <Quiet label="Not now" disabled={asking} onPress={done} />
      </Reveal>
    </Page>
  );
}
