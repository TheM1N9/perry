import { IconClock, IconDeviceLaptop, IconDeviceMobile } from "@tabler/icons-react-native";
import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Image, Share, Text, View } from "react-native";
import { Accent, Bar, Bob, Page, paper, Press, Primary, Quiet, Reveal, Sub, Title, WAVE } from "~/onboarding/kit";
import { font } from "~/theme";

const LAPTOP = require("../../../assets/onboarding/perry-laptop.png");

/**
 * Where Perry's installers are explained and linked: the site's DESKTOP_INSTALL (site/lib/site.ts), which has no
 * address of its own to import from here. Change them together.
 */
const DOWNLOAD_PAGE = "https://github.com/TheM1N9/perry/blob/main/docs/desktop-install.md";

const STEPS = [
  { Icon: IconDeviceLaptop, text: "Get Perry for Mac or Windows" },
  { Icon: IconClock, text: "Open him and follow setup" },
  { Icon: IconDeviceMobile, text: "Scan the code he shows you" },
];

/** For someone who got the phone app first: Perry lives on a computer, and this says how to get him there. */
export default function Nope() {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const send = () => { void Share.share({ message: `Get Perry for your computer: ${DOWNLOAD_PAGE}`, url: DOWNLOAD_PAGE }).catch(() => {}); };
  const copy = async () => {
    await Clipboard.setStringAsync(DOWNLOAD_PAGE);
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1800);
  };

  return (
    <Page>
      <Bar style="dark" />
      <Press label="Back" onPress={() => router.back()} hitSlop={12} style={{ height: 44, justifyContent: "center", alignSelf: "flex-start" }}>
        <Text style={[font("medium"), { fontSize: 15.5, color: paper.ink3 }]}>‹ Back</Text>
      </Press>
      <View style={{ flex: 1, justifyContent: "center" }}>
        <Reveal rise={20} style={{ alignSelf: "center" }}>
          <Bob lift={5}><Image source={LAPTOP} accessibilityLabel="Perry with a laptop" style={{ width: 170, height: 170 }} /></Bob>
        </Reveal>
        <Reveal delay={WAVE.sub} rise={16} style={{ marginTop: 6 }}><Title>Perry lives on your <Accent>computer</Accent></Title></Reveal>
        <Reveal delay={WAVE.body}><Sub>The app connects to him. Set Perry up first, then come back here.</Sub></Reveal>
        <Reveal delay={WAVE.actions} rise={8} style={{ gap: 12, marginTop: 20 }}>
          {STEPS.map(({ Icon, text }, index) => (
            <View key={text} accessible accessibilityLabel={`Step ${index + 1}: ${text}`} style={{ flexDirection: "row", alignItems: "center", gap: 11 }}>
              <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: paper.tealSoft, alignItems: "center", justifyContent: "center" }}>
                <Icon size={17} color={paper.tealInk} />
              </View>
              <Text style={[font("medium"), { fontSize: 14.5, color: paper.ink }]}>{index + 1}. {text}</Text>
            </View>
          ))}
        </Reveal>
      </View>
      <Reveal delay={WAVE.actions + 60} rise={8}>
        <Primary label="Send me the link" onPress={send} />
        <Quiet label={copied ? "Copied" : "Copy link"} onPress={() => void copy()} color={copied ? paper.tealInk : paper.ink3} />
      </Reveal>
    </Page>
  );
}
