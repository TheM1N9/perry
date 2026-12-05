/**
 * While paired, a pairing link (perry://pair?…, scanned with the camera app or opened from another app) asks first,
 * in an action sheet: the same Perry is already paired, and nothing changes; another one replaces it only once the
 * owner says Pair, which unpairs this one (its key, what is kept on the phone, its push) and pairs on the pair screen.
 *
 * The same Perry is known by the link's server id, which every link Perry makes carries (convex/lib/devices.ts). A
 * link without one is the same Perry when it names an address this phone already uses, or when one of its addresses
 * answers with this Perry's id; when none answers, nothing is asked: the pairing could not go ahead anyway.
 */
import * as Linking from "expo-linking";
import { useEffect, useRef } from "react";
import { useAsk } from "~/board/ask";
import { handOff, pairLinkOf, setPairedUp, takeLaunchLink } from "./pair-link";
import type { PairPayload } from "./pairing";
import { usePerry, type Server } from "./provider";
import { probeServer } from "./server";

/** Whether a link is to the Perry this phone is paired with; "unknown" when it can't be told. */
async function samePerry(payload: PairPayload, server: Server, signal: AbortSignal): Promise<"same" | "other" | "unknown"> {
  if (payload.serverId) return payload.serverId === server.serverId ? "same" : "other";
  if (payload.urls.some((url) => url === server.url || server.urls.includes(url))) return "same";
  const probes = await Promise.all(payload.urls.map((url) => probeServer(url, { signal, clock: false })));
  const ids = probes.flatMap((probe) => probe.kind === "ok" ? [probe.version.serverId] : []);
  if (ids.includes(server.serverId)) return "same";
  return ids.length ? "other" : "unknown";
}

export function PairLinkWhilePaired() {
  const { session, unpair } = usePerry();
  const [ask, sheet] = useAsk();
  const server = session!.server;
  // What a link is checked against, kept current for the listener below, which is added once.
  const current = useRef({ server, unpair, ask });
  useEffect(() => { current.current = { server, unpair, ask }; }, [server, unpair, ask]);

  useEffect(() => {
    const leaving = new AbortController();
    const opened = async (url: string | null) => {
      const payload = url && !leaving.signal.aborted ? pairLinkOf(url) : null;
      if (!payload) return;
      if (payload instanceof Error) return current.current.ask({ title: "This pairing link didn't work", message: payload.message });
      const paired = current.current.server;
      const verdict = await samePerry(payload, paired, leaving.signal).catch(() => "unknown" as const);
      if (leaving.signal.aborted) return;
      const { server: now, unpair: forget, ask: show } = current.current;
      // Unpaired or paired anew while the link's addresses were asked: it was about a pairing that is gone.
      if (now.serverId !== paired.serverId) return;
      if (verdict === "same") return show({ title: "Already paired with this Perry" });
      if (verdict === "unknown") return show({ title: "Can't reach the Perry in this link", message: `This phone stays paired with ${now.name || "its Perry"}.` });
      show({
        title: "Pair with the new Perry?",
        message: `This phone will forget ${now.name || "the Perry it's paired with"}.`,
        choice: { label: "Pair" },
        onChoose: () => { handOff(payload); void forget(); },
      });
    };
    setPairedUp(true);
    const subscription = Linking.addEventListener("url", ({ url }) => { void opened(url); });
    // The link that opened the app, unless the pair screen showed first and took it.
    if (takeLaunchLink()) void Linking.getInitialURL().then(opened, () => {});
    return () => { leaving.abort(); setPairedUp(false); subscription.remove(); };
  }, []);

  return sheet;
}
