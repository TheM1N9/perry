/**
 * The connection to the paired server: find which of its addresses answers,
 * check the key, hold the one change stream, and start over with backoff when
 * it drops. Runs until its signal is aborted (the app going to the background,
 * the network changing, unpairing, a retry).
 *
 * What is wrong is told apart, so the banner can say it: this phone has no
 * network; the network is in the way (a sign-in page, DNS); Tailscale is off on
 * this phone; Perry is restarting (it was just there and the network has not
 * changed since, or a proxy in front of it answers for it); or Perry can't be
 * reached at all.
 */
import { BackendError, type BackendClient } from "@/client/backend";
import { api } from "@/convex/_generated/api";
import { probeAddresses, probeServer, unencrypted, type AddressProbe, type Gate, type ServerVersion } from "./server";

export type Connection =
  | { status: "connecting" }
  | { status: "online"; version: ServerVersion }
  /** It was just there and the network has not changed, or a proxy answers for it while it is down (E15). */
  | { status: "restarting" }
  /**
   * `phone`: this phone has no network. `network`: a sign-in page or DNS is in
   * the way (E19). `tailscale`: only Tailscale addresses, and none answer (E5).
   * `server`: no address answers.
   */
  | { status: "offline"; reason: string; cause: "phone" | "network" | "tailscale" | "server" }
  /** The key may not be sent: another Perry answers at this address (E10). Looked at again every minute. */
  | { status: "unauthorized"; reason: string }
  | { status: "outdated"; reason: string; update: "perry" | "app"; url: string };

/** E14: 1, 2, 5, 10, then 30 s, with jitter. */
const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
const OUTDATED_RECHECK_MS = 60_000;
/** For this long after Perry was last seen, an address that refuses on an unchanged network counts as restarting. One that says nothing at all doesn't: the computer sleeps. */
const RESTART_GRACE_MS = 60_000;
/** A proxy (tailscale serve) answering 502 for longer than this means Perry is not running rather than restarting. */
const RESTART_LIMIT_MS = 3 * 60_000;
const STREAM_OPEN_TIMEOUT_MS = 15_000;
const CHECK_TIMEOUT_MS = 10_000;
/** A probe's answer handed on to the watch for the address it found is used within this long, else asked again. */
const FOUND_FRESH_MS = 10_000;
/**
 * Back within this long of leaving, on the same network, the address in use is asked on its own whether it is still
 * this Perry, and taken as soon as it says so; the look for the best address goes on beside it rather than before it,
 * so a return no longer waits on the better addresses' grace (T3 Code #53329).
 */
const RETURN_REUSE_MS = 30 * 60_000;

export type NetworkState = { connected: boolean; changedAt: number };

/**
 * Where a probe found the server: `at` when it answered, `network` the phone's network (its changedAt) when it was
 * asked. Taken only on that same network, while fresh.
 */
export type Found = { url: string; version: ServerVersion; at: number; network: number };

/**
 * When Perry was last seen working, across restarts of the watch. `left`: the address it was live at when the watch
 * last stopped while live (the app going to the background), when, and on which network (its changedAt).
 */
export type Seen = { at: number; left?: { url: string; at: number; network: number } };

/** The look the app started as it launched (provider.tsx), and when it answered. */
/** The look started as the app launched (provider.tsx); `abort` ends it once nothing will take its answer. */
export type LaunchProbe = { probe: Promise<AddressProbe>; settledAt?: number; abort: () => void };

/** The reused address, if it answers now as this Perry (its version as it is now); otherwise null. Its clock is noted only then. */
async function reused(url: string, serverId: string, signal: AbortSignal): Promise<AddressProbe | null> {
  let note: (() => void) | undefined;
  const probe = await probeServer(url, { signal, clock: (given) => { note = given; } });
  if (probe.kind !== "ok" || probe.version.serverId !== serverId) return null;
  note?.();
  return { kind: "ok", url, version: probe.version };
}

/** The probe's answer, or null once the signal aborts first. */
function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  return new Promise((resolve) => {
    const aborted = () => resolve(null);
    if (signal.aborted) return aborted();
    signal.addEventListener("abort", aborted, { once: true });
    void promise.then(resolve, () => resolve(null)).finally(() => signal.removeEventListener("abort", aborted));
  });
}

const PHONE_OFFLINE = "This phone is offline. Perry reconnects when it's back.";

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
    if (signal.aborted) done();
  });
}

/** Resolves when the change stream drops, never opens, or the signal aborts; the stream is closed by then. */
function holdStream(client: BackendClient, gate: Gate, signal: AbortSignal, connected: () => void) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    // A stream a screen started while the gate was shut may be waiting out its own delay.
    client.suspend();
    gate.stream = true;
    const done = () => {
      clearTimeout(timer);
      stop();
      signal.removeEventListener("abort", done);
      gate.stream = false;
      client.suspend();
      resolve();
    };
    const timer = setTimeout(done, STREAM_OPEN_TIMEOUT_MS);
    const stop = client.subscribeConnection(() => {
      if (client.connectionSnapshot() !== "connected") return done();
      clearTimeout(timer);
      connected();
    });
    signal.addEventListener("abort", done);
  });
}

const okOnly = (probe: AddressProbe | null): AddressProbe | null => probe?.kind === "ok" ? probe : null;

export async function watchConnection(options: {
  /** The address the client talks to, and all of the server's addresses in the order to try them. */
  url: string;
  urls: () => Promise<string[]>;
  serverId: string;
  key: string;
  client: BackendClient;
  gate: Gate;
  signal: AbortSignal;
  network: () => NetworkState;
  /** When Perry was last seen working, across restarts of this watch. */
  seen: Seen;
  /** Addresses that have answered before, for the longer first wait on a ts.net certificate (E20). */
  warm: Set<string>;
  /**
   * The address a probe just found the server at, handed to the watch for it (`moved`) so it need not ask again.
   * Taken once, and only while fresh.
   */
  found: { current: Found | null };
  /**
   * The look for the server's addresses the app started as it launched, before the first screen (provider.tsx): the
   * first watch takes its answer instead of asking again, while the phone's network is the one it was asked on. Taken once.
   */
  launch?: { current: LaunchProbe | null };
  /** No Perry Anywhere address to add to the look already started at launch. */
  launchCoversAll?: boolean;
  report: (connection: Connection) => void;
  /** Another of the server's addresses answers instead: the caller opens a client for it. */
  moved: (url: string) => void;
  /** Whether Perry has said that this phone was removed (anywhere.ts): after that he doesn't answer it at all. */
  removed: () => Promise<boolean>;
  refused: () => void;
}) {
  const { url, urls, serverId, key, client, gate, signal, network, seen, warm, found, launch, report, moved, removed, refused } = options;
  let attempt = 0;
  /** An answer already in hand for the next turn: the look that ran beside a reused address whose check failed. */
  let next: AddressProbe | null = null;
  let restartingSince: number | null = null;
  const restarting = (now = Date.now()) => {
    restartingSince ??= now;
    return now - Math.max(restartingSince, seen.at) < RESTART_LIMIT_MS;
  };
  /** Perry was seen a moment ago and the phone's network has not changed since: the server went away, not the phone. */
  const justSeen = () => Date.now() - seen.at < RESTART_GRACE_MS && network().changedAt <= seen.at;
  try {
    while (!signal.aborted) {
      gate.calls = false;
      let delay = BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)]! * (0.8 + Math.random() * 0.4);
      if (!network().connected) {
        // The network listener starts this over when the phone is back.
        report({ status: "offline", reason: PHONE_OFFLINE, cause: "phone" });
        await wait(BACKOFF_MS.at(-1)!, signal);
        continue;
      }
      const gone = await removed();
      if (signal.aborted) break;
      if (gone) return refused();
      const handed = found.current;
      found.current = null;
      const early = launch?.current ?? null;
      if (launch) launch.current = null;
      const left = seen.left;
      seen.left = undefined;
      const onNetwork = network().changedAt;
      const fresh = handed && handed.url === url && handed.version.serverId === serverId && handed.network === onNetwork
        && Date.now() - handed.at < FOUND_FRESH_MS;
      // Reuse the launch probe when it already checks every address. With Perry Anywhere the full
      // look can find an additional route, so it still runs alongside the launch probe.
      const launchedOrAsked = async (pending: Promise<AddressProbe>): Promise<AddressProbe> => {
        if (options.launchCoversAll) {
          const result = await until(pending, signal);
          if (result) return result;
          early?.abort();
          if (!signal.aborted) return ask();
          return { kind: "unreachable", reason: "Stopped.", tailnet: false, silent: true };
        }
        const asked = ask();
        const first = await Promise.race([until(pending, signal).then(okOnly), asked.then(() => null, () => null)]);
        if (first) return first;
        early?.abort();
        return signal.aborted ? { kind: "unreachable", reason: "Stopped.", tailnet: false, silent: true } : await asked;
      };
      const ask = async () => probeAddresses(await urls(), { serverId, signal, warm, paired: true,
        // The address in use is only worth waiting for once it has been used.
        ...(seen.at > -Infinity ? { current: url } : {}) });
      // Back soon on the same network: the address it was live at, asked on its own, and the look beside it. Only an
      // encrypted one (or Tailscale's): a plain-http address waits for the look, which prefers an encrypted one (E21).
      const reuse: boolean = !fresh && !next && left !== undefined && left.url === url && !unencrypted(url)
        && Date.now() - left.at < RETURN_REUSE_MS && onNetwork === left.network;
      const alongside: Promise<AddressProbe | null> | null = reuse ? ask().catch(() => null) : null;
      const given = next;
      next = null;
      // The launch's look, while the network is the one it was asked on and its answer is fresh.
      const launched = early && onNetwork === 0 && (early.settledAt === undefined || Date.now() - early.settledAt < FOUND_FRESH_MS) ? early.probe : null;
      if (early && !launched) early.abort();
      // The key goes to the reused address only once it has said it is this Perry, as after any look.
      // Whichever comes first: a silent address doesn't hold the return past the look beside it.
      const verified = alongside ? await Promise.race([reused(url, serverId, signal), alongside.then(() => null)]) : null;
      const probe: AddressProbe = fresh ? { kind: "ok", url, version: handed.version }
        : verified ?? (alongside ? await until(alongside, signal) : null)
        ?? given ?? (launched ? await launchedOrAsked(launched) : await ask());
      if (signal.aborted) break;
      if (probe.kind === "ok" && probe.url !== url) {
        found.current = { url: probe.url, version: probe.version, at: Date.now(), network: onNetwork };
        return moved(probe.url);
      }
      if (probe.kind === "outdated") {
        report({ status: "outdated", reason: probe.reason, update: probe.update, url: probe.url });
        delay = OUTDATED_RECHECK_MS;
      } else if (probe.kind === "other") {
        // The key is not sent there (the gate stays shut). Looked at again now and then: the paired Perry may only
        // be out of reach for now (another network, Tailscale off), while something else answers at an address.
        report({ status: "unauthorized", reason: probe.reason });
        delay = OUTDATED_RECHECK_MS;
      } else if (probe.kind === "restarting") {
        report(restarting() ? { status: "restarting" } : { status: "offline", cause: "server", reason: "Perry isn't answering on your computer. Check that it is running." });
        delay = probe.retryAfterMs ?? delay;
      } else if (probe.kind === "blocked") {
        report({ status: "offline", cause: "network", reason: probe.reason });
      } else if (probe.kind === "unreachable") {
        if (!network().connected) report({ status: "offline", reason: PHONE_OFFLINE, cause: "phone" });
        else if (justSeen() && !probe.silent) report({ status: "restarting" });
        // Tailscale got through on this same network, so the computer sleeping is as likely as Tailscale off here.
        else if (probe.tailnet && probe.silent && network().changedAt <= seen.at) report({ status: "offline", cause: "tailscale", reason: "No answer from your computer. Check that it's awake and that this phone's Tailscale is on." });
        else report({ status: "offline", cause: probe.tailnet ? "tailscale" : "server", reason: probe.reason });
      } else {
        gate.calls = true;
        // What the screens asked while the server wasn't known yet goes now, beside the key's check and the change
        // stream opening: the first answers come one round trip after the address does, not three.
        client.askUnanswered();
        // The stream is let go of if the check fails.
        const local = new AbortController();
        const release = () => local.abort();
        signal.addEventListener("abort", release);
        let opened = false;
        let checked = false;
        let over = false;
        let live = false;
        const online = () => {
          if (!opened || !checked || over || local.signal.aborted) return;
          attempt = 0;
          restartingSince = null;
          seen.at = Date.now();
          live = true;
          report({ status: "online", version: probe.version });
        };
        // The look beside a reused address: a better address that answers takes over, as after any look.
        void alongside?.then((result) => {
          if (!result || signal.aborted || local.signal.aborted) return;
          if (result.kind === "ok" && result.url !== url) {
            found.current = { url: result.url, version: result.version, at: Date.now(), network: onNetwork };
            moved(result.url);
          }
        });
        const held = holdStream(client, gate, local.signal, () => { opened = true; online(); }).then(() => { over = true; });
        try {
          try {
            await client.call(api.pause.status, { key }, { signal, timeoutMs: CHECK_TIMEOUT_MS });
          } catch (error) {
            local.abort();
            await held;
            throw error;
          }
          checked = true;
          online();
          await held;
          if (signal.aborted) {
            // Left while live (the app going to the background): where it was, for a quick return. Not when the
            // network changed meanwhile: the address is then this network's no longer.
            if (live && network().changedAt === onNetwork) seen.left = { url, at: Date.now(), network: onNetwork };
            break;
          }
          if (opened) {
            // Dropped or went silent: look again at once, as reconnecting until that says otherwise.
            seen.at = Date.now();
            report({ status: "connecting" });
            delay = BACKOFF_MS[0]! * (0.8 + Math.random() * 0.4);
          } else {
            const retryAfter = gate.streamRetryAfterMs;
            if (retryAfter) delay = retryAfter;
            report(justSeen() ? { status: "restarting" } : { status: "offline", cause: "server", reason: retryAfter ? `Perry is busy. Trying again in ${Math.ceil(retryAfter / 1000)} s.` : "Perry answers, but live updates cannot be opened." });
          }
        } catch (error) {
          if (signal.aborted) break;
          // A refused key: a 401 is caught by the fetch itself; a 403 on this check means the same (E6).
          if (error instanceof BackendError && error.status === 403) return refused();
          if (verified && alongside) {
            // The reused address said it was this Perry, then failed the check: the look beside it says where things
            // stand, now, with nothing reported first. Once: that next turn is an ordinary one.
            next = await until(alongside, signal);
            if (signal.aborted) break;
            continue;
          }
          const serverDown = error instanceof BackendError && [502, 503, 504].includes(error.status);
          // It fell asleep in between: no answer at all, where one that restarts refuses.
          const silent = error instanceof Error && error.name === "TimeoutError";
          report(serverDown || (justSeen() && !silent) ? { status: "restarting" }
            : { status: "offline", cause: "server", reason: silent ? "No answer from your computer. Check that it's awake and Perry is open." : error instanceof Error ? error.message : String(error) });
          if (error instanceof BackendError && error.retryAfterMs && Number.isFinite(error.retryAfterMs)) delay = error.retryAfterMs;
        } finally {
          signal.removeEventListener("abort", release);
          local.abort();
        }
      }
      await wait(delay, signal);
    }
  } finally {
    gate.calls = false;
  }
}
