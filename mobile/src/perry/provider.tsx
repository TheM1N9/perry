/**
 * usePerry(): the paired server, this phone's key and the connection to it.
 * Pairing trades a one-time code (scanned, opened as a link or typed) for a
 * key of this phone's own (pairing.ts).
 */
import * as Network from "expo-network";
import { createContext, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { api } from "@/convex/_generated/api";
import { android, localAccess, stopPhone } from "~/phone/access";
import { BackendClient } from "@/client/backend";
import { anywhereAddress, forgetAnywhere, removedAnywhere, type Anywhere } from "./anywhere";
import { watchConnection, type Connection, type Found, type LaunchProbe, type NetworkState, type Seen } from "./connection";
import { showPaired } from "./pair-link";
import { redeem, RedeemError, type PairPayload } from "./pairing";
import { duringUpdate } from "~/updates/perry-note";
import { computerName, perryFetch, probeAddresses, type Gate } from "./server";
import { clearStored, readAnywhere, readStored, writeStored } from "./store";

/** `url` is the address in use; `urls` all of the server's, in the order they are tried; `anywhere` the way that works from any network, tried last. */
export type Server = { url: string; urls: string[]; key: string; serverId: string; name: string; deviceId?: string; anywhere?: Anywhere };
type Session = { server: Server; client: BackendClient; gate: Gate };

/** Why pair() did not pair, as a state the screen can show. `code`: the server turned the code down. */
export class PairError extends Error {
  constructor(message: string, readonly status: "offline" | "restarting" | "unauthorized" | "outdated" | "code", readonly update?: "perry" | "app") {
    super(message);
  }
}

type Perry = {
  /** False until the stored server has been read. */
  ready: boolean;
  session: Session | null;
  connection: Connection;
  /** Why the app is back at pairing, and the address it had. */
  notice: { message: string; url: string } | null;
  pair: (payload: PairPayload) => Promise<void>;
  unpair: () => Promise<void>;
  /** Try again now instead of waiting out the backoff. */
  retry: () => void;
};

const Context = createContext<Perry | null>(null);

export function usePerry(): Perry {
  const perry = use(Context);
  if (!perry) throw new Error("Wrap the app in <PerryProvider>.");
  return perry;
}

/**
 * What a screen showed stays in memory this long after it closes, and for this many reads: opened again, it paints
 * that at once while Perry is asked again. Never on disk (chat payloads keep the client's own, shorter rules).
 */
const IDLE = { ttlMs: 20 * 60_000, limit: 150 };

const REMOVED = "This phone was removed from Perry. To use it again, make a new code in Perry's Settings → Devices.";

/** With an address to pair at again: the port on this phone (anywhere.ts) closes with the pairing. */
const removedFrom = ({ url, urls }: Server) => ({ message: REMOVED, url: urls.includes(url) ? url : urls[0]! });

function parseServer(stored: string | null): Server | null {
  if (!stored) return null;
  try {
    const value = JSON.parse(stored) as Partial<Server>;
    // Before pairing by code, one address was kept.
    const urls = Array.isArray(value.urls) ? value.urls.filter((url): url is string => typeof url === "string") : value.url ? [value.url] : [];
    if (!urls.length || !value.key || !value.serverId) return null;
    return { url: urls[0]!, urls, key: value.key, serverId: value.serverId, name: computerName(value.name ?? ""), ...(value.deviceId ? { deviceId: value.deviceId } : {}) };
  } catch {
    return null; // A stored value this app cannot read: pair again.
  }
}

/** How this phone reaches its Perry from any network, when it was set up for it. */
function storedAnywhere(): Anywhere | undefined {
  try {
    const value = JSON.parse(readAnywhere() ?? "null") as Anywhere | null;
    return value?.secret && value.perry ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The addresses that have answered before, kept with the pairing: their first https look needs no longer wait (E20). */
function parseWarm(stored: string | null, urls: string[]): string[] {
  try {
    const { warm } = JSON.parse(stored ?? "{}") as { warm?: unknown };
    return Array.isArray(warm) ? urls.filter((url) => warm.includes(url)) : [];
  } catch {
    return [];
  }
}

const keepServer = (server: Server, warm: Set<string>) => writeStored(JSON.stringify({
  urls: server.urls, key: server.key, serverId: server.serverId, name: server.name, deviceId: server.deviceId,
  warm: server.urls.filter((url) => warm.has(url)),
}));

/**
 * The pairing as the app launched with it, read as this module loads, and the look for its addresses started then,
 * while the fonts load and the first screen is drawn (T3 Code #51419): the first connection takes its answer rather
 * than asking only after the first frame. Not in the background, where nothing connects. Taken once.
 */
type Launch = { stored: string | null; read: boolean; warm?: Set<string>; probe: LaunchProbe | null };
let launch: Launch = (() => {
  let stored: string | null;
  // A Keychain that cannot be read yet is read again as the provider mounts.
  try { stored = readStored(); } catch { return { stored: null, read: false, probe: null }; }
  const server = parseServer(stored);
  if (!server || AppState.currentState === "background") return { stored, read: true, probe: null };
  const warm = new Set(parseWarm(stored, server.urls));
  const controller = new AbortController();
  const probe: LaunchProbe = {
    probe: probeAddresses(server.urls, { serverId: server.serverId, warm, paired: true, signal: controller.signal }),
    abort: () => controller.abort(),
  };
  // When it answered: an answer from long ago (the app went to the background first) is not taken (connection.ts).
  probe.probe.then(() => { probe.settledAt = Date.now(); }, () => { probe.settledAt = Date.now(); });
  return { stored, read: true, warm, probe };
})();

/** Unknown counts as connected: only a network the phone reports as gone stops the probing. */
const connectedOf = (state: Network.NetworkState) => state.isConnected !== false && state.type !== Network.NetworkStateType.NONE;

export function PerryProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [connection, setConnection] = useState<Connection>({ status: "connecting" });
  const [notice, setNotice] = useState<Perry["notice"]>(null);
  const [active, setActive] = useState(AppState.currentState !== "background");
  const [attempt, setAttempt] = useState(0);
  const network = useRef<NetworkState>({ connected: true, changedAt: 0 });
  /** Per server: when it was last seen working, and which addresses have answered before. */
  const seen = useRef<Seen>({ at: -Infinity });
  const warm = useRef(new Set<string>());
  /** What is being written to the Keychain: forgetting the pairing waits for it, so nothing is written after. */
  const keeping = useRef<Promise<unknown>>(Promise.resolve());
  /** How many addresses are kept as warm; Infinity while a pairing starts or ends, so nothing of the old one is written. */
  const keptWarm = useRef(Infinity);
  /** Where the last probe found the server, for the watch on that address (connection.ts). */
  const found = useRef<Found | null>(null);
  /** The look started at launch, for the first watch on the pairing the app launched with. */
  const launchProbe = useRef<LaunchProbe | null>(null);

  /** Back to pairing: the key is forgotten, and why is shown there. */
  const forget = useCallback(async (why: Perry["notice"]) => {
    setNotice(why);
    setSession(null);
    seen.current = { at: -Infinity };
    warm.current = new Set();
    found.current = null;
    launchProbe.current?.abort();
    launchProbe.current = null;
    keptWarm.current = Infinity;
    forgetAnywhere();
    await keeping.current;
    await clearStored();
  }, []);

  // A client for another address starts with nothing in memory: the old one's answers may be from before a vault
  // change it missed. What the phone keeps on disk still paints the lists at once.
  const open = useCallback((server: Server) => {
    const gate: Gate = { calls: false, stream: false };
    const refused = () => { void forget(removedFrom(server)); };
    const client = new BackendClient(server.url, { fetch: perryFetch(server.key, gate, refused), idle: IDLE, keepShown: true });
    setNotice(null);
    if (!server.anywhere) forgetAnywhere();
    setSession({ server, gate, client });
  }, [forget]);

  // Before the first frame is drawn.
  useLayoutEffect(() => {
    // What the launch read, once: mounted again, the provider reads the Keychain afresh.
    const atLaunch = launch;
    launch = { stored: null, read: false, probe: null };
    let stored: string | null = atLaunch.stored;
    // A Keychain that cannot be read means pairing again, not a blank app.
    if (!atLaunch.read) try { stored = readStored(); } catch { /* as if never paired */ }
    // A key kept from before (iOS keeps Keychain items over a reinstall) is checked by the connection before anything shows it works (E9).
    const server = parseServer(stored);
    if (server) {
      // The launch's look adds the addresses that answer to the same set.
      warm.current = atLaunch.warm ?? new Set(parseWarm(stored, server.urls));
      keptWarm.current = parseWarm(stored, server.urls).length;
      launchProbe.current = atLaunch.probe;
      const anywhere = storedAnywhere();
      open(anywhere ? { ...server, anywhere } : server);
    } else forgetAnywhere();
    setReady(true);
  }, [open]);

  // The client lives as long as its session.
  useEffect(() => () => session?.client.close(), [session]);

  // One change stream per app, closed while it is in the background; looked for again on the way back (E18).
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setActive(state !== "background"));
    return () => subscription.remove();
  }, []);

  // A changed network (Wi-Fi to cellular, Tailscale on or off) means looking for the server's addresses again (E4, E14).
  useEffect(() => {
    let mounted = true;
    let last: string | null = null;
    const apply = (state: Network.NetworkState, initial: boolean) => {
      const connected = connectedOf(state);
      const kind = `${connected}:${state.type ?? ""}`;
      if (kind === last || !mounted) return;
      const first = last === null;
      last = kind;
      const back = connected && !network.current.connected;
      network.current = { connected, changedAt: initial && first ? 0 : Date.now() };
      if (initial && first) return;
      if (back) setConnection((current) => current.status === "offline" && current.cause === "phone" ? { status: "connecting" } : current);
      setAttempt((count) => count + 1);
    };
    const subscription = Network.addNetworkStateListener((state) => apply(state, false));
    void Network.getNetworkStateAsync().then((state) => apply(state, true), () => {});
    return () => { mounted = false; subscription.remove(); };
  }, []);

  useEffect(() => {
    if (!session || !active) return;
    const controller = new AbortController();
    const { server, client, gate } = session;
    void watchConnection({
      url: server.url,
      urls: async () => {
        const anywhere = server.anywhere && await anywhereAddress(server.anywhere);
        return anywhere ? [...server.urls, anywhere] : server.urls;
      },
      removed: async () => server.anywhere ? removedAnywhere() : false,
      serverId: server.serverId, key: server.key, client, gate,
      signal: controller.signal, network: () => network.current, seen: seen.current, warm: warm.current, found, launch: launchProbe,
      launchCoversAll: !server.anywhere,
      report: (connection) => {
        setConnection(duringUpdate(connection, server.serverId));
        // An address that answered for the first time is kept, so the next cold start waits no longer for it than usual.
        if (connection.status === "online" && !controller.signal.aborted && warm.current.size > keptWarm.current) {
          keptWarm.current = warm.current.size;
          keeping.current = keepServer(server, warm.current).catch(() => {});
        }
      },
      // Another address answers (the phone left the Wi-Fi): the same server over it, with a client of its own.
      moved: (url) => { if (!controller.signal.aborted) open({ ...server, url }); },
      refused: () => { void forget(removedFrom(server)); },
    });
    return () => controller.abort();
  }, [session, active, attempt, open, forget]);

  const pair = useCallback(async (payload: PairPayload) => {
    if (!network.current.connected) throw new PairError("This phone is offline. Connect to Wi-Fi or cellular data, then try again.", "offline");
    // A new pairing starts from nothing known about the server, and the old one's connection writes nothing meanwhile.
    keptWarm.current = Infinity;
    await keeping.current;
    warm.current = new Set();
    seen.current = { at: -Infinity };
    // The network as the probe found it, and when it answered: the watch takes its answer only on the same network.
    const onNetwork = network.current.changedAt;
    const probe = await probeAddresses(payload.urls, { serverId: payload.serverId, warm: warm.current });
    const probedAt = Date.now();
    switch (probe.kind) {
      case "outdated": throw new PairError(probe.reason, "outdated", probe.update);
      // The code is not sent to another server (E10).
      case "other": throw new PairError(`A different Perry answers at ${probe.url}${payload.name ? `, not “${computerName(payload.name)}”` : ""}. Make a new code on the computer you want to pair with.`, "unauthorized");
      case "restarting": throw new PairError(`${probe.reason} Try again in a moment.`, "restarting");
      case "blocked":
      case "unreachable": throw new PairError(probe.reason, "offline");
    }
    let paired;
    try {
      paired = await redeem(probe.url, payload.code);
    } catch (error) {
      throw new PairError(error instanceof Error ? error.message : String(error), error instanceof RedeemError ? "code" : "offline");
    }
    const server: Server = {
      url: probe.url, urls: payload.urls, key: paired.key, serverId: probe.version.serverId,
      name: computerName(payload.name || probe.version.name), ...(paired.device ? { deviceId: paired.device } : {}),
    };
    await keepServer(server, warm.current);
    keptWarm.current = warm.current.size;
    setConnection({ status: "connecting" });
    // Just found there: the connection need not ask it again.
    found.current = { url: probe.url, version: probe.version, at: probedAt, network: onNetwork };
    // Said before the app's first screen is up, so the moment covers it from the first frame.
    showPaired(server.name);
    open(server);
  }, [open]);

  const unpair = useCallback(async () => {
    // Stop locally first. Give the computer a bounded chance to remove this phone before closing its client.
    if (session && connection.status === "online" && localAccess()) {
      try {
        stopPhone();
        await session.client.call(api.phoneUse.configure, {
          key: session.server.key, platform: android ? "android" : "ios", enabled: false,
        }, { timeoutMs: 1500 });
      } catch { /* Offline unpairing still clears the local credentials. */ }
    }
    await forget(null);
  }, [connection.status, forget, session]);
  const retry = useCallback(() => { setConnection({ status: "connecting" }); setAttempt((count) => count + 1); }, []);

  const value = useMemo(() => ({ ready, session, connection, notice, pair, unpair, retry }), [ready, session, connection, notice, pair, unpair, retry]);
  return <Context value={value}>{children}</Context>;
}
