/**
 * usePerry(): the paired server, this phone's key and the connection to it.
 * M1 (pairing by QR and code) replaces how pair() gets its key.
 */
import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { BackendClient, BackendError } from "@/client/backend";
import { api } from "@/convex/_generated/api";
import { watchConnection, type Connection } from "./connection";
import { perryFetch, probeServer, serverUrl, type Gate } from "./server";
import { clearStored, readStored, writeStored } from "./store";

export type Server = { url: string; key: string; serverId: string; name: string };
type Session = { server: Server; client: BackendClient; gate: Gate };

/** Why pair() did not pair, as a connection state the screen can show. */
export class PairError extends Error {
  constructor(message: string, readonly status: "offline" | "restarting" | "unauthorized" | "outdated") {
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
  pair: (address: string, key: string) => Promise<void>;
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

function parseServer(stored: string | null): Server | null {
  if (!stored) return null;
  try {
    const value = JSON.parse(stored) as Partial<Server>;
    return value.url && value.key && value.serverId ? { url: value.url, key: value.key, serverId: value.serverId, name: value.name ?? "" } : null;
  } catch {
    return null; // A stored value this app cannot read: pair again.
  }
}

export function PerryProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [connection, setConnection] = useState<Connection>({ status: "connecting" });
  const [notice, setNotice] = useState<Perry["notice"]>(null);
  const [active, setActive] = useState(AppState.currentState !== "background");
  const [attempt, setAttempt] = useState(0);

  /** Back to pairing: the key is forgotten, and why is shown there. */
  const forget = useCallback(async (why: Perry["notice"]) => {
    setNotice(why);
    setSession(null);
    await clearStored();
  }, []);

  const open = useCallback((server: Server) => {
    const gate = { calls: false, stream: false };
    const refused = () => { void forget({ message: "This phone was removed from Perry. Connect it again.", url: server.url }); };
    setNotice(null);
    setConnection({ status: "connecting" });
    setSession({ server, gate, client: new BackendClient(server.url, { fetch: perryFetch(server.key, gate, refused) }) });
  }, [forget]);

  useEffect(() => {
    let mounted = true;
    void readStored()
      // A Keychain that cannot be read means pairing again, not a blank app.
      .catch(() => null)
      .then((stored) => {
        if (!mounted) return;
        const server = parseServer(stored);
        if (server) open(server);
        setReady(true);
      });
    return () => { mounted = false; };
  }, [open]);

  // The client lives as long as its session.
  useEffect(() => () => session?.client.close(), [session]);

  // One change stream per app, closed while it is in the background.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setActive(state !== "background"));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!session || !active) return;
    const controller = new AbortController();
    const { server, client, gate } = session;
    void watchConnection({ url: server.url, serverId: server.serverId, key: server.key, client, gate, signal: controller.signal, report: setConnection });
    return () => controller.abort();
  }, [session, active, attempt]);

  const pair = useCallback(async (address: string, key: string) => {
    const url = serverUrl(address);
    if (!url) throw new PairError("That is not a web address.", "offline");
    const probe = await probeServer(url);
    if (probe.kind !== "ok") throw new PairError(probe.reason, probe.kind === "unreachable" ? "offline" : probe.kind);
    let refused = false;
    const client = new BackendClient(url, { fetch: perryFetch(key, { calls: true, stream: false }, () => { refused = true; }) });
    try {
      await client.call(api.pause.status, { key }, { timeoutMs: 10_000 });
    } catch (error) {
      if (refused) throw new PairError("Perry did not accept that key.", "unauthorized");
      const restarting = error instanceof BackendError && [502, 503, 504].includes(error.status);
      throw new PairError(error instanceof Error ? error.message : String(error), restarting ? "restarting" : "offline");
    } finally {
      client.close();
    }
    const server = { url, key, serverId: probe.version.serverId, name: probe.version.name };
    await writeStored(JSON.stringify(server));
    open(server);
  }, [open]);

  const unpair = useCallback(() => forget(null), [forget]);
  const retry = useCallback(() => { setConnection({ status: "connecting" }); setAttempt((count) => count + 1); }, []);

  const value = useMemo(() => ({ ready, session, connection, notice, pair, unpair, retry }), [ready, session, connection, notice, pair, unpair, retry]);
  return <Context value={value}>{children}</Context>;
}
