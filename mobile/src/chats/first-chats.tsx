/**
 * The Chats list on the first run: while there has been no chat at all, Perry cheering and three things to ask, which
 * start a new chat with their words already in the composer. Seen once per Perry: the first chat, or tapping one of
 * these, ends it (kept on the phone, only ever added to: see kept.ts).
 */
import { useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Image, Text, View } from "react-native";
import { Press, Reveal } from "~/onboarding/kit";
import { font, useColors } from "~/theme";
import { keepDraft } from "./drafts";
import { readKeptNow, writeKept } from "./kept";
import { openNewChat } from "./picks";

const CHEER = require("../../assets/onboarding/perry-cheer.png");
const KEPT = "welcomed";
const MAX_SERVERS = 20;
const STARTERS = ["What's on today?", "Remind me when I get home", "What did we decide in standup?"];

type Kept = { servers: string[] };

/** Whether this Perry's first run is still on, and the way to end it. */
export function useFirstRun(serverId: string): [boolean, () => void] {
  const [first, setFirst] = useState(() => !readKeptNow<Kept>(KEPT)?.servers?.includes(serverId));
  const end = useCallback(() => {
    setFirst(false);
    const servers = (readKeptNow<Kept>(KEPT)?.servers ?? []).filter((id) => id !== serverId);
    writeKept(KEPT, { servers: [...servers, serverId].slice(-MAX_SERVERS) });
  }, [serverId]);
  return [first, end];
}

export function FirstChats({ serverId, onStart }: { serverId: string; onStart: () => void }) {
  const router = useRouter();
  const colors = useColors();
  const ask = (text: string) => {
    keepDraft(serverId, "new", { text: `${text} `, files: [] });
    openNewChat(serverId);
    onStart();
    router.push("/chat/new");
  };
  return (
    <View testID="first-chats" style={{ alignItems: "center", paddingHorizontal: 28, paddingVertical: 24 }}>
      <Reveal rise={20}><Image source={CHEER} accessibilityLabel="Perry cheering" style={{ width: 110, height: 110 }} /></Reveal>
      <Reveal delay={80} rise={14}><Text accessibilityRole="header" style={[font("medium"), { fontSize: 24, letterSpacing: -0.48, color: colors.foreground, textAlign: "center", marginTop: 4 }]}>You're connected</Text></Reveal>
      <Reveal delay={140}><Text style={[font("regular"), { fontSize: 14.5, color: colors.mutedForeground, textAlign: "center", marginTop: 6 }]}>Ask by text, voice note or photo.</Text></Reveal>
      <View style={{ alignSelf: "stretch", gap: 7, marginTop: 16 }}>
        {STARTERS.map((text, index) => (
          <Reveal key={text} delay={[200, 250, 294][index]} rise={8}>
            <Press label={text} onPress={() => ask(text)} style={{ height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}>
              <Text style={[font("medium"), { fontSize: 14, color: colors.foreground }]}>{text}</Text>
            </Press>
          </Reveal>
        ))}
      </View>
    </View>
  );
}
