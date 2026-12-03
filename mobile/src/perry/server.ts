/** Reaching a Perry server: its address, its version (GET /api/version, no key) and the fetch that carries the key. */
import { fetch as expoFetch } from "expo/fetch";
import type { BackendFetch } from "@/client/backend";

/** The oldest and newest server API this app speaks (apiVersion from /api/version). */
const MIN_API_VERSION = 1;
const MAX_API_VERSION = 1;
const PROBE_TIMEOUT_MS = 10_000;

export type ServerVersion = { apiVersion: number; perryVersion: string; commit: string; serverId: string; name: string };

export type Probe =
  | { kind: "ok"; version: ServerVersion }
  /** The two sides speak different versions; retrying soon will not help. */
  | { kind: "outdated"; reason: string }
  /** Something answers at the address, but Perry behind it is not ready (502, 503, 504, 429). */
  | { kind: "restarting"; reason: string; retryAfterMs?: number }
  | { kind: "unreachable"; reason: string };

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

/** Plain HTTP to anything but this device. */
export function unencrypted(url: string): boolean {
  return url.startsWith("http:") && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(url);
}

export const UNENCRYPTED_WARNING = "This address is not encrypted (http). Unless it is a Tailscale address, others on the network can read your key and messages.";

export async function probeServer(url: string, signal?: AbortSignal): Promise<Probe> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, PROBE_TIMEOUT_MS);
  signal?.addEventListener("abort", stop);
  if (signal?.aborted) stop();
  try {
    const response = await expoFetch(`${url}/api/version`, { signal: controller.signal, redirect: "error" });
    if (response.status === 404) return { kind: "outdated", reason: "Update Perry on your computer: this version does not work with the app." };
    if (response.status === 429 || [502, 503, 504].includes(response.status)) {
      const seconds = Number(response.headers.get("retry-after"));
      return { kind: "restarting", reason: `Perry is not ready yet (${response.status}).`, ...(seconds > 0 ? { retryAfterMs: Math.min(seconds, 300) * 1000 } : {}) };
    }
    const version = await response.json().catch(() => null) as Partial<ServerVersion> | null;
    if (!response.ok || typeof version?.apiVersion !== "number" || typeof version.serverId !== "string") {
      return { kind: "unreachable", reason: `${url} answered, but not as Perry. A sign-in page on this network may be in the way.` };
    }
    if (version.apiVersion < MIN_API_VERSION) return { kind: "outdated", reason: "Update Perry on your computer: this version does not work with the app." };
    if (version.apiVersion > MAX_API_VERSION) return { kind: "outdated", reason: "Update the app: Perry on your computer is newer than it understands." };
    return { kind: "ok", version: { apiVersion: version.apiVersion, serverId: version.serverId, perryVersion: String(version.perryVersion ?? ""), commit: String(version.commit ?? ""), name: String(version.name ?? "") } };
  } catch (error) {
    if (timedOut) return { kind: "unreachable", reason: `No answer from ${url} after ${PROBE_TIMEOUT_MS / 1000} seconds.` };
    return { kind: "unreachable", reason: `Can't reach ${url}. ${error instanceof Error ? error.message : ""}`.trim() };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/**
 * What may leave the phone. Both stay shut until the server at the address has
 * shown it is the paired one. The change stream has its own, opened only by the
 * connection, so a stream a screen started never runs beside it.
 */
export type Gate = { calls: boolean; stream: boolean };

/**
 * The fetch the backend client uses on a phone: expo/fetch, which can stream.
 * Nothing leaves through a shut gate, and redirects are refused so the key
 * cannot be passed on.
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
    return response;
  };
}
