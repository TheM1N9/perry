import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";

/**
 * Devices paired with Perry: desktop pets on the owner's other computers
 * (convex/pet.ts), and phone and desktop apps (convex/devices.ts), which
 * server/devices.ts lets in. What the pairing and the server share.
 */

/** A paired pet's key starts with this, so the server tells it from the dashboard key at a glance. */
export const PET_KEY_PREFIX = "pet_";
/** A phone's or desktop app's key starts with this instead. */
export const DEVICE_KEY_PREFIX = "dev_";

export const DEVICE_KINDS = ["pet", "phone", "desktop"] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

// --- Pairing codes, shared by Settings → Desktop pet and Settings → Devices ---

/** How long a pairing code works once made: time to walk over to the other device and scan or type it. */
export const PAIRING_MS = 10 * 60_000;
/** Wrong codes tried while one is open, before it is closed: guessing one of 30^8 codes this many times goes nowhere. */
export const PAIRING_MISSES = 10;
/** A code's letters: no 0 and O, 1, I and L, or U, so it reads out and types without doubt. */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
const CODE_LENGTH = 8;

export function newCode(): string {
  let code = "";
  while (code.length < CODE_LENGTH) {
    // 240 is the largest multiple of 30 under 256, so every letter is as likely as the next.
    for (const byte of crypto.getRandomValues(new Uint8Array(16))) if (byte < 240 && code.length < CODE_LENGTH) code += CODE_LETTERS[byte % 30];
  }
  return code;
}

/** As typed: any case, with or without its dash or spaces. */
export const plainCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** A new device key: 256 random bits after its prefix. */
export function newKey(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return prefix + btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * This Perry's id for apps, so one that finds a server at an address it
 * remembers knows it is the same one (C5, /api/version). Stable for as long
 * as this install's database is: it is derived from the computer's own id,
 * which the database keeps (server/sync/tracker.ts), never that id itself.
 */
export function serverId(): string | null {
  const device = (globalThis as { __perry?: { runtime?: { sync?: { device?: string } } } }).__perry?.runtime?.sync?.device;
  return device ? createHash("sha256").update(`perry server id\n${device}`).digest("hex").slice(0, 24) : null;
}

/** The port Perry's server listens on. */
export const perryPort = () => Number(process.env.PERRY_PORT ?? process.env.PORT ?? 7377);

/**
 * Whether Perry's server listens beyond this computer, so a phone, another
 * computer's runner or pet, or a synced Perry can reach it. Only when
 * PERRY_HOST (in .env.local, or the environment) names an address other than
 * loopback, such as 0.0.0.0: unset, the server listens on 127.0.0.1 alone
 * (scripts/perry.ts), and `perry setup` asks whether to let other devices in.
 */
export function listensOnNetwork(host = process.env.PERRY_HOST): boolean {
  return Boolean(host?.trim()) && !/^(127\.\d+\.\d+\.\d+|localhost|::1|\[::1\])$/.test(host!.trim());
}

/**
 * What to do to let other devices in, for where Perry says they can't reach it. When PERRY_HOST comes from the
 * environment that starts Perry (scripts/perry.ts sets PERRY_HOST_SOURCE), Settings can't change it, so it says so.
 */
export function networkAccessHint(env: NodeJS.ProcessEnv = process.env): string {
  return env.PERRY_HOST_SOURCE === "environment"
    ? "PERRY_HOST is set in the environment that starts Perry, so change or remove it there to let your phone or other computers in."
    : "To let your phone or other computers in, turn on “Let other devices reach Perry” in Settings → Devices.";
}

/** Keys and codes are kept only as this: a SHA-256, in hex. */
export async function hashOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * This computer's addresses another device may reach Perry at: its Tailscale
 * one first (100.64.0.0/10), which works wherever the owner is signed in and
 * is encrypted on the way, then its local network's, home networks' own
 * ranges before others. Adapters only this computer can reach (Hyper-V and
 * WSL, Docker, VirtualBox, VMware, bridges) and self-assigned addresses are
 * left out.
 */
export function reachableAddresses(): Array<{ address: string; tailscale: boolean }> {
  const found: Array<{ address: string; tailscale: boolean; rank: number }> = [];
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    if (/^(vEthernet|docker|br-|veth|virbr|vboxnet|VirtualBox|VMware)/i.test(name)) continue;
    for (const address of addresses ?? []) {
      if (address.family !== "IPv4" || address.internal || address.address.startsWith("169.254.")) continue;
      const [a, b] = address.address.split(".").map(Number);
      const tailscale = a === 100 && b >= 64 && b <= 127;
      const rank = tailscale ? 0 : a === 192 && b === 168 ? 1 : a === 172 && b >= 16 && b <= 31 ? 2 : a === 10 ? 3 : 4;
      found.push({ address: address.address, tailscale, rank });
    }
  }
  return found.sort((x, y) => x.rank - y.rank).map(({ address, tailscale }) => ({ address, tailscale }));
}

/** Where the Tailscale command line is, when it is not on PATH (macOS's app keeps its own). */
const TAILSCALE_PATHS = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "C:\\Program Files\\Tailscale\\tailscale.exe"];

function tailscaleJson(args: string[]): Promise<unknown> {
  const tryRun = (bin: string) => new Promise<unknown>((resolve) => {
    execFile(/*turbopackIgnore: true*/ bin, [...args, "--json"], { timeout: 3000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) { resolve(undefined); return; }
      try { resolve(JSON.parse(stdout)); } catch { resolve(undefined); }
    });
  });
  return tryRun("tailscale").then(async (found) => {
    if (found !== undefined) return found;
    for (const bin of TAILSCALE_PATHS) if (existsSync(/*turbopackIgnore: true*/ bin)) { const again = await tryRun(bin); if (again !== undefined) return again; }
    return undefined;
  });
}

/**
 * The https address `tailscale serve` gives Perry, when it is set up to
 * (perry remote): an https://<computer>.<tailnet>.ts.net whose root proxies to
 * this server's port. Only read, never changed; null without Tailscale, with
 * it logged out, or with serve pointing elsewhere.
 */
export async function tailscaleServeUrl(port = perryPort()): Promise<string | null> {
  const serve = await tailscaleJson(["serve", "status"]) as { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> } | undefined;
  for (const [host, web] of Object.entries(serve?.Web ?? {})) {
    const proxy = web.Handlers?.["/"]?.Proxy;
    if (!proxy) continue;
    let target: URL;
    try { target = new URL(proxy.includes("://") ? proxy : `http://${proxy}`); } catch { continue; }
    if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(target.hostname) || Number(target.port || 80) !== port) continue;
    const [name, servedPort] = host.split(/:(?=\d+$)/);
    if (!name?.endsWith(".ts.net")) continue;
    return servedPort && servedPort !== "443" ? `https://${name}:${servedPort}` : `https://${name}`;
  }
  return null;
}

/**
 * Every address an app may reach this Perry at, best first (C2): the https
 * one `tailscale serve` gives, then, when the server listens beyond this
 * computer, its Tailscale address, then its local network's. Empty when it
 * listens on loopback alone and Tailscale does not serve it: nothing else
 * can reach it then (E3).
 */
export async function pairingUrls(): Promise<Array<{ url: string; via: "tailscale-https" | "tailscale" | "lan" }>> {
  const port = perryPort();
  const served = await tailscaleServeUrl(port);
  const urls: Array<{ url: string; via: "tailscale-https" | "tailscale" | "lan" }> = served ? [{ url: served, via: "tailscale-https" }] : [];
  if (listensOnNetwork()) for (const address of reachableAddresses()) urls.push({ url: `http://${address.address}:${port}`, via: address.tailscale ? "tailscale" : "lan" });
  return urls;
}

/** What an app scans to pair (C2): the one-time code and where to find this Perry; never the owner's key (E74). */
export function pairingLink(code: string, urls: string[], server: string, name: string): string {
  const query = new URLSearchParams({ v: "1", c: code });
  for (const url of urls) query.append("u", url);
  query.set("s", server);
  query.set("n", name);
  return `perry://pair?${query.toString()}`;
}
