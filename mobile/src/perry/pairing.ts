/**
 * Pairing (contract C2): the QR code's link, and trading its one-time code for
 * a key of this phone's own with devices:redeem.
 */
import Constants from "expo-constants";
import { Platform } from "react-native";
import { BackendClient, BackendError } from "@/client/backend";
import { perryFetch, serverUrl } from "./server";
import { readInstallId, writeInstallId } from "./store";

/** What the QR code in Settings → Devices carries, or what was typed. */
export type PairPayload = {
  code: string;
  /** In the order to try them: https ts.net, Tailscale IP, LAN. */
  urls: string[];
  /** Unknown when an address is typed: the server that answers there is taken. */
  serverId?: string;
  name?: string;
};

const LINK_VERSION = "1";
const MAX_URLS = 8;

/** Repeated keys, + as a space; URLSearchParams in React Native has no getAll. */
function query(text: string): Map<string, string[]> {
  const params = new Map<string, string[]>();
  for (const part of text.split("&")) {
    if (!part) continue;
    const equals = part.indexOf("=");
    const [name, value] = (equals < 0 ? [part, ""] : [part.slice(0, equals), part.slice(equals + 1)]).map((piece) => {
      try { return decodeURIComponent(piece.replace(/\+/g, " ")); } catch { return ""; }
    }) as [string, string];
    params.set(name, [...(params.get(name) ?? []), value]);
  }
  return params;
}

/**
 * perry://pair?v=1&c=CODE&u=<url>&u=<url>&s=<serverId>&n=<name>, as scanned,
 * pasted or opened as a link. A string that is not one is null; a link this app
 * is too old for, or one without a code or a usable address, is an Error.
 */
export function parsePairLink(text: string): PairPayload | Error | null {
  const match = /^perry:\/\/pair\/?\?([\s\S]*)$/i.exec(text.trim());
  if (!match) return null;
  return pairPayload(query(match[1]!));
}

/** The same fields as route parameters (the link opened the app at /pair). */
export function pairPayload(params: Map<string, string[]> | Record<string, string | string[] | undefined>): PairPayload | Error {
  const all = (name: string) => {
    const value = params instanceof Map ? params.get(name) : params[name];
    return value === undefined ? [] : Array.isArray(value) ? value : [value];
  };
  const version = all("v")[0];
  if (version !== undefined && version !== LINK_VERSION) return new Error("This pairing code is from a newer Perry than this app understands. Update the app.");
  const code = plainCode(all("c")[0] ?? "");
  if (!code) return new Error("This QR code has no pairing code in it. Make a new one in Perry's Settings → Devices.");
  const urls = [...new Set(all("u").map(serverUrl).filter((url): url is string => url !== null))].slice(0, MAX_URLS);
  if (urls.length === 0) {
    return new Error("Perry has no address this phone can use yet. On your computer, open Perry's Settings → Devices, set up “Reach Perry from anywhere” (Tailscale) or turn on “Let other devices reach Perry”, then make a new code.");
  }
  const serverId = all("s")[0] || undefined;
  const name = all("n")[0] || undefined;
  return { code, urls, ...(serverId ? { serverId } : {}), ...(name ? { name } : {}) };
}

/** As typed: any case, with or without its dash or spaces. */
export const plainCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** XXXX-XXXX, as Perry shows it. */
export const shownCode = (code: string) => {
  const plain = plainCode(code).slice(0, 8);
  return plain.length > 4 ? `${plain.slice(0, 4)}-${plain.slice(4)}` : plain;
};

/** This install's id, made once and kept with the key: pairing again replaces the old device instead of adding one (E8). */
async function installId(): Promise<string> {
  const stored = await readInstallId().catch(() => null);
  if (stored) return stored;
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  await writeInstallId(id).catch(() => {});
  return id;
}

export class RedeemError extends Error {}

const NEW_CODE = "Make a new code in Perry's Settings → Devices.";

/** The server's own words, with how to get a new code when they leave it out (E1, E2). Expiry is the server's, never this phone's clock (E22). */
function redeemProblem(message: string): RedeemError {
  return new RedeemError(/settings/i.test(message) ? message : `${message.replace(/\.?$/, ".")} ${NEW_CODE}`);
}

/**
 * Trades the code for a key at an address that has already answered as the
 * right server. Gives back the key and this phone's device id.
 */
export async function redeem(url: string, code: string): Promise<{ key: string; device: string }> {
  const client = new BackendClient(url, { fetch: perryFetch("", { calls: true, stream: false }, () => {}) });
  const args = {
    code: plainCode(code),
    name: (Constants.deviceName || (Platform.OS === "ios" ? "iPhone" : Platform.OS === "android" ? "Android phone" : "Phone")).slice(0, 80),
    kind: "phone" as const,
    platform: `${Platform.OS} ${String(Platform.Version ?? "")}`.trim().slice(0, 40),
    appVersion: Constants.expoConfig?.version ?? "",
    installId: await installId(),
  };
  try {
    const { value } = await client.call<{ key?: unknown; device?: unknown; error?: unknown }>("devices:redeem", args, { timeoutMs: 30_000 });
    // Like pet:redeem, a wrong code may come back as an answer rather than an error, so the server can count it.
    if (typeof value?.error === "string") throw redeemProblem(value.error);
    if (typeof value?.key !== "string" || !value.key) throw new RedeemError("Perry answered without a key. Update Perry on your computer, then pair again.");
    return { key: value.key, device: String(value.device ?? "") };
  } catch (error) {
    if (error instanceof RedeemError) throw error;
    if (error instanceof BackendError && error.status === 404) throw new RedeemError("This Perry can't pair phones yet. Update Perry on your computer: open Perry's dashboard there, find Updates in its Settings, and install the update.");
    if (error instanceof BackendError && error.status === 429) throw new RedeemError(`Too many tries. ${error.retryAfterMs ? `Wait ${Math.ceil(error.retryAfterMs / 1000)} seconds and try again.` : "Wait a little and try again."}`);
    if (error instanceof BackendError && error.status < 500) throw redeemProblem(error.message);
    throw new RedeemError(`Perry could not finish pairing: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    client.close();
  }
}
