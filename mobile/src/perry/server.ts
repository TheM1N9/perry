/** Reaching a Perry server: its addresses, its version (GET /api/version, no key) and the fetch that carries the key. */
import { fetch as expoFetch } from "expo/fetch";
import { Platform } from "react-native";
import type { BackendFetch } from "@/client/backend";
import { isAnywhere } from "./anywhere";
import { noteServerTime } from "./clock";

/** The oldest and newest server API this app speaks (apiVersion from /api/version). */
const MIN_API_VERSION = 1;
const MAX_API_VERSION = 1;
/** Each address gets this long to answer (E4). */
const PROBE_TIMEOUT_MS = 3_000;
/** The first request to a ts.net address can wait while Tailscale issues its certificate (E20). */
const FIRST_HTTPS_PROBE_TIMEOUT_MS = 15_000;
/** Reaching Perry from anywhere starts with finding him through a relay. */
const ANYWHERE_PROBE_TIMEOUT_MS = 8_000;
/** The other addresses are asked this long before that one, which then stays unused at home and over Tailscale. */
const ANYWHERE_HEAD_START_MS = 500;
/** The change stream carries a comment every 15 s; this long without a byte means it has stalled. */
const STREAM_STALL_MS = 40_000;

/** A computer's name as people know it: a Mac's own ends in ".local", which belongs to its address. */
export const computerName = (name: string) => name.replace(/\.local$/i, "");

/** `features`: what this Perry can do for the phone, by name; `phoneRecording`: it can record a meeting from the phone. One older than the app says neither (perry/skew.ts). */
export type ServerVersion = { apiVersion: number; perryVersion: string; commit: string; serverId: string; name: string; phoneRecording: boolean; features: string[] };

/** The names a server gave, and the one that Perry versions with only the flag gave. */
function featuresOf(version: object): string[] {
  const { features, phoneRecording } = version as { features?: unknown; phoneRecording?: unknown };
  if (Array.isArray(features)) return features.filter((name): name is string => typeof name === "string");
  return phoneRecording === 1 ? ["phoneRecording"] : [];
}

export type Probe =
  | { kind: "ok"; version: ServerVersion }
  /** The two sides speak different versions; retrying soon will not help. */
  | { kind: "outdated"; reason: string; update: "perry" | "app" }
  /** Something answers at the address, but Perry behind it is not ready (502, 503, 504, 429). */
  | { kind: "restarting"; reason: string; retryAfterMs?: number }
  /** A sign-in page, a name that does not resolve (`dns`): the network is in the way, not Perry. */
  | { kind: "blocked"; reason: string; dns?: boolean }
  /** `silent`: nothing came back at all in time, as from a sleeping computer; one that is only restarting refuses at once. */
  | { kind: "unreachable"; reason: string; silent?: boolean };

/** An address as typed to an origin, or null. A ts.net name defaults to https, anything else to http. */
export function serverUrl(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `${/\.ts\.net(?=[:/]|$)/i.test(text) ? "https" : "http"}://${text}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** Plain HTTP to anything but this device or a Tailscale address (Tailscale encrypts everything it carries, as iroh does) (E21). */
export function unencrypted(url: string): boolean {
  const kind = addressKind(url);
  return url.startsWith("http:") && kind !== "This device" && kind !== "Tailscale" && kind !== "Anywhere";
}

export const UNENCRYPTED_WARNING = "This address is not encrypted (http): others on this network could read your key and messages. Use it only on a network you trust, or pair over Tailscale.";

/** The host of an address, lower case: a name, an IPv4 address, or an IPv6 address without its brackets. */
const host = (url: string) => {
  const rest = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^/?#]*@/, "");
  const ipv6 = /^\[([^\]]+)\]/.exec(rest);
  return (ipv6 ? ipv6[1]! : rest.replace(/[:/?#].*$/, "")).toLowerCase();
};

/** The same for the owner to read: the port on this phone is no address of the computer's. */
const named = (url: string) => isAnywhere(url) ? "your computer" : host(url);

const ipv4 = (name: string) => /^\d+\.\d+\.\d+\.\d+$/.test(name) ? name.split(".").map(Number) : null;

/** A ts.net name, or an address in Tailscale's 100.64.0.0/10 or fd7a:115c:a1e0::/48. */
export function tailnet(url: string): boolean {
  const name = host(url);
  if (name.endsWith(".ts.net") || name.startsWith("fd7a:115c:a1e0:")) return true;
  const four = ipv4(name);
  return four !== null && four[0] === 100 && four[1]! >= 64 && four[1]! < 128;
}

/**
 * The local network: 10/8, 172.16/12, 192.168/16 and link-local 169.254/16; IPv6's unique local fc00::/7 and link-local
 * fe80::/10; and a name only the local network knows (one without a dot, .local, .lan, .home.arpa, .internal).
 */
function localNetwork(name: string): boolean {
  const four = ipv4(name);
  if (four) {
    const [a, b] = four as [number, number];
    return a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  if (name.includes(":")) return /^f[cd][0-9a-f]{0,2}:/.test(name) || /^fe[89ab][0-9a-f]?:/.test(name);
  return !name.includes(".") || /\.(local|lan|home\.arpa|internal)$/.test(name);
}

/** How this phone reaches Perry at `url`, in a word: over Tailscale, the Wi-Fi it shares with the computer, or the internet. */
export function addressKind(url: string): "Tailscale" | "Wi-Fi" | "This device" | "Internet" | "Anywhere" {
  if (isAnywhere(url)) return "Anywhere";
  if (tailnet(url)) return "Tailscale";
  const name = host(url);
  if (name === "localhost" || name === "::1" || ipv4(name)?.[0] === 127) return "This device";
  return localNetwork(name) ? "Wi-Fi" : "Internet";
}

const tsNet = (url: string) => /^https:\/\/[^/]+\.ts\.net(:|$)/i.test(url);

const OUTDATED_PERRY = "Update Perry on your computer: this version does not work with the app. To update, open Perry's dashboard there, find Updates in its Settings, and install the update.";

/**
 * `clock: false`: a Perry that may not be the paired one, whose clock is not taken as Perry's (clock.ts). A function:
 * handed the noting of its clock, for the caller to do only if it takes this address.
 */
export async function probeServer(url: string, options: { signal?: AbortSignal; timeoutMs?: number; clock?: boolean | ((note: () => void) => void) } = {}): Promise<Probe> {
  const { signal } = options;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const controller = new AbortController();
  const stop = () => controller.abort();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  signal?.addEventListener("abort", stop);
  if (signal?.aborted) stop();
  try {
    // No key goes with this request, so a redirect can be looked at instead of refused: Perry never redirects it, a sign-in page does.
    const sentAt = Date.now();
    const response = await expoFetch(`${url}/api/version`, { signal: controller.signal, redirect: "manual", headers: { accept: "application/json" } });
    if (response.status === 0 || (response.status >= 300 && response.status < 400)) {
      return { kind: "blocked", reason: `This network sends ${host(url)} to a sign-in page. Sign in to the Wi-Fi, or switch networks.` };
    }
    if (response.status === 404) return { kind: "outdated", reason: OUTDATED_PERRY, update: "perry" };
    if (response.status === 429 || [502, 503, 504].includes(response.status)) {
      const seconds = Number(response.headers.get("retry-after"));
      return { kind: "restarting", reason: `Perry is not ready yet (${response.status}).`, ...(seconds > 0 ? { retryAfterMs: Math.min(seconds, 300) * 1000 } : {}) };
    }
    const version = await response.json().catch(() => null) as (Partial<ServerVersion> & { now?: unknown }) | null;
    if (!response.ok || typeof version?.apiVersion !== "number" || typeof version.serverId !== "string") {
      return { kind: "blocked", reason: `${host(url)} answered, but not as Perry. A sign-in page on this network may be in the way.` };
    }
    const receivedAt = Date.now();
    if (typeof options.clock === "function") options.clock(() => noteServerTime(version.now, sentAt, receivedAt));
    else if (options.clock !== false) noteServerTime(version.now, sentAt, receivedAt);
    if (version.apiVersion < MIN_API_VERSION) return { kind: "outdated", reason: OUTDATED_PERRY, update: "perry" };
    if (version.apiVersion > MAX_API_VERSION) return { kind: "outdated", reason: "Update the app: Perry on your computer is newer than it understands.", update: "app" };
    return { kind: "ok", version: { apiVersion: version.apiVersion, serverId: version.serverId, perryVersion: String(version.perryVersion ?? ""), commit: String(version.commit ?? ""), phoneRecording: (version as { phoneRecording?: unknown }).phoneRecording === 1, features: featuresOf(version), name: computerName(String(version.name ?? "")) } };
  } catch (error) {
    if (timedOut) return { kind: "unreachable", silent: true, reason: `No answer from ${named(url)} after ${timeoutMs / 1000} seconds.` };
    const message = error instanceof Error ? error.message : String(error);
    // iOS, Android and browsers each word a name that does not resolve differently.
    if (/hostname could not be found|unable to resolve host|unknownhost|name_not_resolved|getaddrinfo|enotfound|no address associated/i.test(message)) {
      return { kind: "blocked", dns: true, reason: `${host(url)} cannot be found (DNS). ${tailnet(url) ? "Is Tailscale on?" : "Check the address and the network."}` };
    }
    // The port on this phone broke it off because its call got no answer: nobody refused.
    return { kind: "unreachable", silent: isAnywhere(url), reason: `Can't reach ${named(url)}.` };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

export type AddressProbe =
  | { kind: "ok"; url: string; version: ServerVersion }
  | { kind: "outdated"; url: string; reason: string; update: "perry" | "app" }
  /** Every address that answered is another Perry (E10). */
  | { kind: "other"; url: string; reason: string }
  | { kind: "restarting"; reason: string; retryAfterMs?: number }
  | { kind: "blocked"; reason: string }
  /** No address answered. `tailnet`: all of them were Tailscale addresses (E5). `silent`: the one in use did not even refuse. */
  | { kind: "unreachable"; reason: string; tailnet: boolean; silent: boolean };

/** How long an address that answered waits for a better one (earlier in the list) still asking before it is taken. */
const BETTER_ADDRESS_GRACE_MS = 250;
/** The same while the address in use is the one still asking: a move to another starts over with nothing in memory. */
const CURRENT_ADDRESS_GRACE_MS = 1_500;

/**
 * Asks every address at once and takes the best that answers as the expected
 * server (any server when `serverId` is not known yet, as when an address is
 * typed): the earliest in the list, so an address that answers waits a moment
 * (BETTER_ADDRESS_GRACE_MS; longer for `current`, the one in use) for a better
 * one still asking, and no longer. An unencrypted address (Wi-Fi, over http)
 * waits for every encrypted one before it to answer or time out.
 * The way that works from anywhere (anywhere.ts) is last in the list and asked
 * last: once the others have had a moment, or all have failed, or at once when
 * it is the one in use.
 * Nothing but this keyless request goes to an address before it has answered
 * with the right server id. The rest are let go once one is taken.
 */
export async function probeAddresses(urls: string[], options: { serverId?: string; signal?: AbortSignal; warm?: Set<string>; current?: string; paired?: boolean } = {}): Promise<AddressProbe> {
  const { serverId, signal, warm, current } = options;
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener("abort", stop);
  if (signal?.aborted) stop();
  const probes: (Probe | undefined)[] = urls.map(() => undefined);
  const isPerry = (probe: Probe | undefined) => probe?.kind === "ok" && (!serverId || probe.version.serverId === serverId);
  /** Each answer's clock, noted only for the address taken: another Perry answering meanwhile must not set it. */
  const clocks: (() => void)[] = [];
  /**
   * The address to take: the first in order that answered as the server or as outdated, once every better one has
   * answered. Once the grace has passed, a better one still asking is passed over for the server, never for outdated
   * (any web server answers 404), and never by an unencrypted address while an encrypted one is still asked: the key
   * and messages go over the one that is.
   */
  const decided = (graceOver: boolean) => {
    let asking = false;
    let askingEncrypted = false;
    for (let index = 0; index < urls.length; index++) {
      const probe = probes[index];
      const open = unencrypted(urls[index]!);
      if (probe === undefined) { if (!graceOver) return null; asking = true; askingEncrypted ||= !open; continue; }
      if (isPerry(probe) && !(open && askingEncrypted)) return index;
      if (probe.kind === "outdated" && !asking) return index;
    }
    return null;
  };
  const inUse = current === undefined ? -1 : urls.indexOf(current);
  /** Longer only for the address in use still asking, and better than the one that answered (`index`). */
  const graceMs = (index: number) => inUse >= 0 && inUse < index && probes[inUse] === undefined ? CURRENT_ADDRESS_GRACE_MS : BETTER_ADDRESS_GRACE_MS;
  let taken: number | null = null;
  try {
    taken = await new Promise<number | null>((resolve) => {
      let grace: ReturnType<typeof setTimeout> | undefined;
      let since: number | undefined;
      let settled = false;
      let askLast: (() => void) | undefined;
      let headStart: ReturnType<typeof setTimeout> | undefined;
      const finish = (index: number | null) => { if (settled) return; settled = true; clearTimeout(grace); clearTimeout(headStart); resolve(index); };
      const look = () => {
        if (settled) return;
        const index = decided(false);
        if (index !== null) return finish(index);
        if (probes.every((probe) => probe !== undefined)) return finish(decided(true));
        if (probes.every((probe, index) => probe !== undefined || isAnywhere(urls[index]!))) askLast?.();
        // An answer from a worse address: taken after the grace unless a better one answers first.
        const next = decided(true);
        if (next === null) return;
        // Counted from the first such answer, and looked at again with each one: the address in use may have answered.
        since ??= performance.now();
        clearTimeout(grace);
        grace = setTimeout(() => { const index = decided(true); if (index !== null) finish(index); }, Math.max(0, since + graceMs(next) - performance.now()));
      };
      if (!urls.length || signal?.aborted) return finish(null);
      urls.forEach((url, index) => {
        const timeoutMs = isAnywhere(url) ? ANYWHERE_PROBE_TIMEOUT_MS : tsNet(url) && !warm?.has(url) ? FIRST_HTTPS_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS;
        const ask = () => void probeServer(url, { signal: controller.signal, timeoutMs, clock: (note) => { clocks[index] = note; } })
          .then((probe) => { probes[index] = probe; look(); });
        if (!isAnywhere(url) || url === current || urls.length === 1) return ask();
        askLast = () => { askLast = undefined; clearTimeout(headStart); ask(); };
        // Perry already answered on the Wi-Fi, and only a better address is waited for: this one isn't needed.
        headStart = setTimeout(() => { if (!probes.some(isPerry)) askLast?.(); }, ANYWHERE_HEAD_START_MS);
      });
      controller.signal.addEventListener("abort", () => finish(null), { once: true });
    });
  } finally {
    // The addresses still asking are let go: the one taken is all that is needed.
    signal?.removeEventListener("abort", stop);
    stop();
  }
  if (taken !== null) {
    const url = urls[taken]!;
    const probe = probes[taken]!;
    clocks[taken]?.();
    if (probe.kind === "ok") {
      warm?.add(url);
      return { kind: "ok", url, version: probe.version };
    }
    if (probe.kind === "outdated") return { kind: "outdated", url, reason: probe.reason, update: probe.update };
  }
  const failures: { url: string; probe: Exclude<Probe, { kind: "ok" }> }[] = [];
  let other: string | null = null;
  urls.forEach((url, index) => {
    const probe = probes[index];
    if (!probe) return;
    if (probe.kind === "ok") other ??= url;
    else failures.push({ url, probe });
  });
  const restarting = failures.find((failure) => failure.probe.kind === "restarting")?.probe as Extract<Probe, { kind: "restarting" }> | undefined;
  if (restarting) return { kind: "restarting", reason: restarting.reason, retryAfterMs: restarting.retryAfterMs };
  if (other) return { kind: "other", url: other, reason: `A different Perry answers at ${host(other)}. Pair again to use it.` };
  // A ts.net name that does not resolve is Tailscale (MagicDNS) being off on this phone, not the network in the way.
  const blocked = failures.find(({ url, probe }) => probe.kind === "blocked" && !(probe.dns && tailnet(url)));
  if (blocked) return { kind: "blocked", reason: blocked.probe.reason };
  const allTailnet = urls.length > 0 && urls.every(tailnet);
  // iOS asks once before the app may reach the local network; turned down, every LAN address fails like a dead one (E21).
  const anywhere = urls.some(isAnywhere);
  const localHint = !anywhere && Platform.OS === "ios" && urls.some((url) => addressKind(url) === "Wi-Fi")
    ? " If you turned off Local Network for Perry, turn it on in the iPhone's Settings → Perry." : "";
  // Away from home, only the Tailscale addresses can work: worth saying when the phone has some to try (E5).
  const awayHint = !anywhere && !allTailnet && urls.some(tailnet) ? " Away from your home network? Turn on Tailscale on this phone." : "";
  return {
    kind: "unreachable",
    tailnet: allTailnet,
    silent: failures.some(({ url, probe }) => url === current && probe.kind === "unreachable" && probe.silent),
    reason: allTailnet ? "Can't reach Perry over Tailscale. Turn on Tailscale on this phone."
      // Once paired, the address says nothing to the owner; what to look at does.
      : (urls.length === 1 && options.paired ? "No answer from your computer. Check that it's awake and Perry is open."
        : urls.length === 1 ? failures[0]?.probe.reason ?? `Can't reach ${host(urls[0]!)}.`
        : "Can't reach Perry at any of its addresses. Check that your computer is on and Perry is open.") + awayHint + localHint,
  };
}

/**
 * What may leave the phone. Both stay shut until the server at the address has
 * shown it is the paired one. The change stream has its own, opened only by the
 * connection, so a stream a screen started never runs beside it.
 * `streamRetryAfterMs` is the server's Retry-After when it last turned the stream away (E17, E18).
 */
export type Gate = { calls: boolean; stream: boolean; streamRetryAfterMs?: number };

type Body = NonNullable<Awaited<ReturnType<BackendFetch>>["body"]>;

/**
 * The change stream's body, failing the read when no byte has come for
 * STREAM_STALL_MS: a connection that died without closing (a dropped Wi-Fi,
 * a sleeping proxy) otherwise looks like a quiet server forever.
 */
function watchedBody(body: Body): Body {
  return {
    getReader() {
      const reader = body.getReader();
      return {
        read: () => new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(new TypeError("Perry's live updates went silent."));
            void reader.cancel().catch(() => {});
          }, STREAM_STALL_MS);
          reader.read().then(resolve, reject).finally(() => clearTimeout(timer));
        }),
        cancel: (reason?: unknown) => reader.cancel(reason),
        releaseLock: () => reader.releaseLock(),
        closed: reader.closed,
      } as ReturnType<Body["getReader"]>;
    },
  } as Body;
}

/**
 * The fetch the backend client uses on a phone: expo/fetch, which can stream.
 * Nothing leaves through a shut gate, and redirects are refused so the key
 * cannot be passed on. A 401 means this phone's key no longer works (E6).
 */
export function perryFetch(key: string, gate: Gate, onRefused: () => void): BackendFetch {
  return async (url, init) => {
    const events = url.endsWith("/api/backend/events");
    if (!(events ? gate.stream : gate.calls)) throw new TypeError("Perry is not connected yet.");
    // The change stream takes the key as a header; calls carry it in their arguments.
    const headers = events ? { ...init.headers, authorization: `Bearer ${key}` } : init.headers;
    let response;
    try {
      response = await expoFetch(url, { ...init, headers, redirect: "error" });
    } catch (error) {
      // expo/fetch reports an abort as its own error; the client expects the signal's reason (a TimeoutError).
      init.signal?.throwIfAborted();
      throw error;
    }
    if (response.status === 401) {
      onRefused();
      // Thrown as a lost connection, so no screen shows an error while the app returns to pairing.
      throw new TypeError("Perry no longer accepts this key.");
    }
    if (!events) return response;
    if (!response.ok) {
      const seconds = Number(response.headers.get("retry-after"));
      gate.streamRetryAfterMs = seconds > 0 ? Math.min(seconds, 300) * 1000 : undefined;
      return response;
    }
    gate.streamRetryAfterMs = undefined;
    const body = response.body;
    return { ok: response.ok, status: response.status, headers: response.headers, json: () => response.json(), body: body && watchedBody(body as Body) };
  };
}
