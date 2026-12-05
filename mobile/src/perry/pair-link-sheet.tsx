/**
 * While paired, a pairing link (perry://pair?…, scanned with the camera app or opened from another app) asks first,
 * in an action sheet: the same Perry is already paired, and nothing changes; another one replaces it only once the
 * owner says Pair, which unpairs this one (its key, what is kept on the phone, its push) and pairs on the pair screen.
 */
import * as Linking from "expo-linking";
import { useEffect, useRef } from "react";
import { useAsk } from "~/board/ask";
import { handOff, pairLinkOf, setPairedUp, takeLaunchLink } from "./pair-link";
import { usePerry } from "./provider";

export function PairLinkWhilePaired() {
  const { session, unpair } = usePerry();
  const [ask, sheet] = useAsk();
  const { serverId, name } = session!.server;
  // What a link is checked against, kept current for the listener below, which is added once.
  const current = useRef({ serverId, name, unpair, ask });
  useEffect(() => { current.current = { serverId, name, unpair, ask }; }, [serverId, name, unpair, ask]);

  useEffect(() => {
    let mounted = true;
    const opened = (url: string | null) => {
      const payload = url && mounted ? pairLinkOf(url) : null;
      if (!payload) return;
      const { serverId, name, unpair: forget, ask: show } = current.current;
      if (payload instanceof Error) return show({ title: "This pairing link didn't work", message: payload.message });
      if (payload.serverId === serverId) return show({ title: "Already paired with this Perry" });
      show({
        title: "Pair with the new Perry?",
        message: `This phone will forget ${name || "the Perry it's paired with"}.`,
        choice: { label: "Pair" },
        onChoose: () => { handOff(payload); void forget(); },
      });
    };
    setPairedUp(true);
    const subscription = Linking.addEventListener("url", ({ url }) => opened(url));
    // The link that opened the app, unless the pair screen showed first and took it.
    if (takeLaunchLink()) void Linking.getInitialURL().then(opened, () => {});
    return () => { mounted = false; setPairedUp(false); subscription.remove(); };
  }, []);

  return sheet;
}
