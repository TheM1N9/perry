/**
 * Which Perry the desktop app talks to, with what key, and the few things it
 * asks of it outside the live queries (live.js): whether it is up, whether it
 * is still the one this computer paired with, pairing, and starting it.
 *
 * On Perry's own computer: the checkout's .env.local, as the pet and the CLI
 * find it (checkoutOf, for an installed app), or a prebuilt Perry's settings.env
 * in Perry's folder (settingsFile). On another computer: the device key it got for a pairing code
 * (devices:redeem), kept in desktop.json in Perry's folder with the server's
 * address and id. The owner key never leaves Perry's computer.
 *
 * Nothing here logs a key, a keyed address or a response body.
 */

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { currentDir, releaseProgram } from "./release.js";

const DEFAULT_PORT = "7377";
/** The lowest server API this app can pair with (GET /api/version). */
const API_VERSION = 1;
/** The longest `perry start` takes: the login shell, an unfinished quit, a failed Perry stopped first, then 90 s for him to be ready. */
const START_TIMEOUT_MS = 180_000;
const OUTPUT_KEPT = 4000;
/** How long one address gets to answer /api/version. */
const PROBE_TIMEOUT_MS = 5000;
/** The first request to a ts.net address can wait while Tailscale issues its certificate (E20). */
const FIRST_HTTPS_PROBE_TIMEOUT_MS = 15_000;
/** The most addresses a pairing link may name. */
const MAX_URLS = 8;
/** ts.net addresses that have answered already, so only the first look waits for a certificate. Small, and started over when full. */
const warm = new Set();
const WARM_KEPT = 16;

export function readJson(file) {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    // Missing or half-written: as if nothing were saved.
    return {};
  }
}

/** The desktop app's own file: window bounds, the pet's mode, and a paired computer's key (so only the owner may read it). */
export function desktopState(home) {
  const file = join(home, "desktop.json");
  return {
    file,
    read: () => readJson(file),
    save(patch) {
      mkdirSync(home, { recursive: true, mode: 0o700 });
      const next = `${file}.next`;
      writeFileSync(next, `${JSON.stringify({ ...readJson(file), ...patch }, null, 2)}\n`, { mode: 0o600 });
      renameSync(next, file);
    },
  };
}

/** The `perry` command `perry setup` writes in Perry's folder (scripts/perry.ts, link). */
export const launcherFile = (home, platform = process.platform) => join(home, "bin", platform === "win32" ? "perry.cmd" : "perry");

/**
 * The checkout whose .env.local holds Perry's key. Run from source, it is the
 * folder above pet/ (`repo`). An installed app is nowhere near one: the `perry`
 * launcher names it, as the folder it runs Perry from. Only read, and asked
 * each time, so a Perry set up or moved while the app runs is found.
 */
export function checkoutOf({ repo, home, platform = process.platform }) {
  if (existsSync(join(repo, "scripts", "perry.ts"))) return repo;
  return launcherCheckout(home, platform) ?? repo;
}

/** The checkout the `perry` launcher runs on Bun (`--cwd "<checkout>"`), or null: none, or a release's launcher. */
export function launcherCheckout(home, platform = process.platform) {
  try {
    const named = /--cwd "([^"]+)"/.exec(readFileSync(launcherFile(home, platform), "utf8"))?.[1];
    return named && existsSync(join(named, "scripts", "perry.ts")) ? named : null;
  } catch {
    // No launcher: Perry was never set up on this computer.
    return null;
  }
}

/**
 * The file holding this computer's Perry's key and port: a checkout's .env.local (checkoutOf), else a prebuilt
 * Perry's settings.env in his folder (the perry command's release, or the one this app carries: release.js).
 */
export function settingsFile({ repo, home, platform = process.platform }) {
  const checkout = checkoutOf({ repo, home, platform });
  return existsSync(join(checkout, "scripts", "perry.ts")) ? join(checkout, ".env.local") : join(home, "settings.env");
}

export const envFile = (repo) => readSettings(join(repo, ".env.local"));

/** KEY=value lines, comments left out. */
export function readSettings(file) {
  const values = {};
  if (!existsSync(file)) return values;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq > 0 && !line.trimStart().startsWith("#")) values[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return values;
}

/**
 * A device key from pairing wins; then this computer's own Perry (the file
 * first: Settings can rotate the key while the app runs); with neither, the
 * app asks to pair, offering the address the pet here was paired with.
 */
export function resolveConnection({ repo, home, env = process.env }) {
  const state = desktopState(home).read();
  if (typeof state.server === "string" && typeof state.key === "string") {
    // Every address the pairing link named, in its order; the one that answered last is `base`.
    const servers = Array.isArray(state.servers) ? state.servers.filter((url) => typeof url === "string") : [];
    return { mode: "paired", base: state.server, key: state.key, serverId: state.serverId ?? null, servers: servers.includes(state.server) ? servers : [state.server, ...servers] };
  }
  const file = readSettings(settingsFile({ repo, home }));
  const key = file.DASHBOARD_KEY || env.DASHBOARD_KEY || "";
  const local = env.PERRY_URL ?? `http://127.0.0.1:${env.PERRY_PORT ?? file.PERRY_PORT ?? DEFAULT_PORT}`;
  if (key) return { mode: "local", base: local.replace(/\/+$/, ""), key, serverId: null };
  const pet = readJson(join(home, "pet.json"));
  return { mode: "unpaired", base: typeof pet.server === "string" ? pet.server : "", key: "", serverId: null };
}

/** Perry's address as typed: with or without http://, and its port only when it is not Perry's usual one. */
export function serverOrigin(typed) {
  const text = String(typed ?? "").trim();
  if (!text) return null;
  let url;
  try { url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`); } catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  // Read from what was typed: URL drops a port that is the scheme's own, and perry-box:80 means 80.
  if (!/^https?:\/\//i.test(text) && !/:\d+$/.test(text.split(/[/?#]/)[0])) url.port = DEFAULT_PORT;
  return url.origin;
}

/**
 * perry://pair?v=1&c=CODE&u=<url>&u=<url>&s=<serverId>&n=<name>, the link Settings → Devices copies (C2), or null
 * for anything else. Its addresses are tried in order (E4), and only the Perry it names is paired with (E10).
 */
export function parsePairLink(text) {
  const match = /^perry:\/\/pair\/?\?([\s\S]*)$/i.exec(String(text ?? "").trim());
  if (!match) return null;
  const query = new URLSearchParams(match[1]);
  const urls = [...new Set(query.getAll("u").map(serverOrigin).filter(Boolean))].slice(0, MAX_URLS);
  return { code: query.get("c") ?? "", urls, serverId: query.get("s") || null, name: query.get("n") || null };
}

const hostOf = (url) => { try { return new URL(url).hostname.replace(/^\[|\]$/g, ""); } catch { return url; } };
const tsNet = (url) => /^https:\/\/[^/]+\.ts\.net(:|\/|$)/i.test(url);

/** A ts.net name, or an address in Tailscale's 100.64.0.0/10 or fd7a:115c:a1e0::/48. */
export function tailnet(url) {
  const name = hostOf(url).toLowerCase();
  if (name.endsWith(".ts.net") || name.startsWith("fd7a:115c:a1e0:")) return true;
  const [a, b] = name.split(".").map(Number);
  return /^\d+\.\d+\.\d+\.\d+$/.test(name) && a === 100 && b >= 64 && b < 128;
}

/** Plain HTTP that leaves this computer outside Tailscale, which encrypts what it carries (E21). */
export const unencrypted = (url) => /^http:\/\//i.test(url ?? "") && !/^(localhost|127\.\d+\.\d+\.\d+|::1)$/.test(hostOf(url)) && !tailnet(url);

/** Why a request failed, in words the owner can act on (E5, E19). */
function failureReason(url, error) {
  const message = `${error?.message ?? ""} ${error?.cause?.message ?? ""} ${error?.cause?.code ?? ""}`;
  if (error?.name === "TimeoutError") return `No answer from ${hostOf(url)}.${tailnet(url) ? " Is Tailscale on on this computer?" : ""}`;
  if (/NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) {
    return `${hostOf(url)} cannot be found (DNS). ${tailnet(url) ? "Is Tailscale on on this computer?" : "Check the address and this computer's network."}`;
  }
  if (/redirect/i.test(message)) return `This network sends ${hostOf(url)} to a sign-in page. Sign in to the Wi-Fi, or switch networks.`;
  if (/INTERNET_DISCONNECTED|ENETUNREACH|NETWORK_CHANGED/i.test(message)) return "This computer is offline.";
  if (/CONNECTION_REFUSED|ECONNREFUSED/i.test(message)) return `Nothing answers at ${hostOf(url)}. Is Perry running there?`;
  return null;
}

async function getJson(fetch, url, signal, timeoutMs = PROBE_TIMEOUT_MS) {
  const response = await fetch(url, { signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]), cache: "no-store", redirect: "error" });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

export async function healthy(fetch, base, signal) {
  try {
    const { status, body } = await getJson(fetch, `${base}/api/backend/http/health`, signal);
    return status === 200 && body?.ok === true && body.service === "perry";
  } catch {
    return false;
  }
}

/**
 * { version } with { apiVersion, serverId, ... }, or { reason } when the server has no /api/version (an older
 * Perry), answers as something else (a sign-in page) or can't be reached. No key goes with it.
 */
async function probeVersion(fetch, base, signal) {
  const first = tsNet(base) && !warm.has(base);
  try {
    const { status, body } = await getJson(fetch, `${base}/api/version`, signal, first ? FIRST_HTTPS_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS);
    if (status === 200 && body && typeof body === "object" && typeof body.serverId === "string") {
      if (tsNet(base)) {
        if (warm.size >= WARM_KEPT) warm.clear();
        warm.add(base);
      }
      return { version: body };
    }
    if (status === 429 || status >= 502) return { reason: `Perry at ${hostOf(base)} isn't ready yet (${status}). It may be restarting.` };
    return { reason: status === 404 ? null : `${hostOf(base)} answered, but not as Perry. A sign-in page on this network may be in the way.` };
  } catch (error) {
    return { reason: signal?.aborted ? null : failureReason(base, error) };
  }
}

/** { apiVersion, serverId, ... }, or null when the server has no /api/version (an older Perry) or can't be reached. */
export async function serverVersion(fetch, base, signal) {
  return (await probeVersion(fetch, base, signal)).version ?? null;
}

/**
 * Where the key may be sent, if anywhere: Perry answers, and for a paired
 * computer it is the same Perry (another one at an address never sees the
 * key). A paired computer's addresses are tried in turn, the one that worked
 * last first, then the rest in the pairing link's order (E4), so leaving the
 * home network for Tailscale finds Perry again by itself.
 * { state: "ok" | "down" | "other", base, reason?, desktopFrame? }: keep the window capability
 * from a paired server's identity check, so opening the window needs no second trip to /api/version.
 */
export async function locate(fetch, connection, signal) {
  if (connection.mode !== "paired" || !connection.serverId) {
    return { state: await healthy(fetch, connection.base, signal) ? "ok" : "down", base: connection.base };
  }
  const order = [connection.base, ...(connection.servers ?? []).filter((url) => url !== connection.base)];
  let other = null;
  const reasons = [];
  for (const base of order) {
    if (signal?.aborted) break;
    const { version, reason } = await probeVersion(fetch, base, signal);
    if (version?.serverId === connection.serverId) return { state: "ok", base, desktopFrame: version.desktopFrame };
    if (version) other ??= base;
    else if (reason) reasons.push(reason);
  }
  if (other) return { state: "other", base: other };
  // Every address on the tailnet, and none answering: Tailscale is the likely gap.
  const tailscale = order.length > 1 && order.every(tailnet) ? "None of Perry's Tailscale addresses answer. Is Tailscale on on this computer?" : null;
  const away = order.length > 1 && !order.every(tailnet) && order.some(tailnet) ? " Away from Perry's network? Turn on Tailscale on this computer." : "";
  return { state: "down", base: connection.base, reason: tailscale ?? (reasons[0] ? `${reasons[0]}${away}` : away.trim() || undefined) };
}

/** "ok" | "down" | "other", for one address: see locate(). */
export async function reachable(fetch, connection, signal) {
  return (await locate(fetch, connection, signal)).state;
}

/** One backend call with this connection's key; a failure carries the status. */
export async function call(fetch, connection, path, args = {}, signal) {
  const response = await fetch(`${connection.base}/api/backend/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path, args: { ...args, key: connection.key } }),
    signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
    redirect: "error",
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.error) {
    const error = new Error(typeof body?.error === "string" ? body.error : `Perry's server answered ${response.status}.`);
    error.status = response.status;
    error.retryAfter = Number(response.headers.get("retry-after")) || null;
    throw error;
  }
  return { value: body.value, reads: Array.isArray(body.reads) ? body.reads : null };
}

/**
 * A pairing code traded for this computer's own device key. `address` is an address as typed, or the pairing
 * link Settings → Devices copies, whose addresses are tried in turn and which names the Perry to pair with: the
 * code goes to no other (E4, E10). Throws with what the owner should read; the server's own words for a code
 * that expired, was used, or was closed after 10 wrong tries (E1, E2).
 */
export async function pair(fetch, home, { address, code, appVersion }) {
  const link = parsePairLink(address) ?? parsePairLink(code);
  const candidates = link ? link.urls : [serverOrigin(address)].filter(Boolean);
  if (link && !candidates.length) throw new Error("That pairing link names no address this computer can use. On Perry's computer, open Settings → Devices, set up “Reach Perry from anywhere” or turn on “Let other devices reach Perry”, then copy a new one.");
  if (!candidates.length) throw new Error("That isn't an address. It looks like http://192.168.1.20:7377 or https://name.ts.net.");
  const typed = (parsePairLink(code) ? "" : String(code ?? "").trim()) || link?.code || "";
  if (!typed) throw new Error("Enter the pairing code.");
  let server = null;
  let version = null;
  let other = null;
  const reasons = [];
  for (const candidate of candidates) {
    const probe = await probeVersion(fetch, candidate);
    if (probe.version && (!link?.serverId || probe.version.serverId === link.serverId)) { server = candidate; version = probe.version; break; }
    if (probe.version) other ??= candidate;
    else if (probe.reason) reasons.push(probe.reason);
  }
  if (!version) {
    if (other) throw new Error(`A different Perry answers at ${other}${link?.name ? `, not “${link.name}”` : ""}. Copy a new pairing link on the computer you want to pair with.`);
    if (!link && await healthy(fetch, candidates[0])) throw new Error("Update Perry on your main computer, then pair again: it is too old for the desktop app.");
    const where = candidates.length > 1 ? "at any of its addresses" : `at ${candidates[0]}`;
    const tailscale = candidates.some(tailnet) ? " Is Tailscale on on this computer?" : "";
    throw new Error(`Perry didn't answer ${where}. ${reasons[0] ?? `Is it running there, and is this computer on the same network or Tailscale?`}${reasons[0] && !reasons[0].includes("Tailscale") ? tailscale : ""}`);
  }
  // Without its id there would be no telling it from another Perry at that address.
  if (!(version.apiVersion >= API_VERSION) || typeof version.serverId !== "string") throw new Error("Update Perry on your main computer, then pair again.");
  const state = desktopState(home);
  const installId = state.read().installId ?? randomUUID();
  state.save({ installId });
  const response = await fetch(`${server}/api/backend/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: "devices:redeem", args: { code: typed, name: hostname(), kind: "desktop", platform: process.platform, appVersion, installId } }),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  const answer = await response.json().catch(() => null);
  const paired = answer?.value;
  if (typeof paired?.key !== "string") {
    if (response.status === 429) {
      const seconds = Number(response.headers.get("retry-after"));
      throw new Error(`Too many tries. ${seconds > 0 ? `Wait ${Math.ceil(seconds)} seconds and try again.` : "Wait a little and try again."}`);
    }
    throw new Error(paired?.error ?? answer?.error ?? "Perry did not pair this computer.");
  }
  state.save({ server, servers: link ? candidates : [server], key: paired.key, serverId: version.serverId });
  return { server };
}

/** Another of a paired computer's addresses answered (locate): it is the one tried first from now on. */
export function moveTo(home, base) {
  const state = desktopState(home);
  if (typeof state.read().key === "string") state.save({ server: base });
}

export const unpair = (home) => desktopState(home).save({ server: undefined, servers: undefined, key: undefined, serverId: undefined });

/**
 * Perry's own command for this home (written by `perry setup`), else Bun running this checkout's CLI, else the release
 * in use (release.js); `args` what it is asked, `direct` not by that command. [program, args, env it needs besides].
 */
export function perryCommand({ repo, home, env = process.env, platform = process.platform, args = ["start"], execPath = process.execPath, direct = false }) {
  const launcher = launcherFile(home, platform);
  if (!direct && existsSync(launcher)) {
    return platform === "win32" ? [env.COMSPEC || "cmd.exe", ["/d", "/s", "/c", `""${launcher}" ${args.join(" ")}"`]] : [launcher, args];
  }
  // A checkout's own CLI first, as its .env.local is the settings read (settingsFile); else the release in use.
  const script = join(repo, "scripts", "perry.ts");
  const release = currentDir(home);
  if (!existsSync(script) && existsSync(join(release, "scripts", "perry.mjs"))) {
    const { program, env: needs } = releaseProgram(release, { platform, execPath });
    return [program, [join(release, "scripts", "perry.mjs"), ...args], needs];
  }
  if (!existsSync(script)) return null;
  const own = join(homedir(), ".bun", "bin", platform === "win32" ? "bun.exe" : "bun");
  return [env.PERRY_BUN || (existsSync(own) ? own : "bun"), ["--cwd", repo, script, ...args]];
}

/** End a command and everything it started: its process group on POSIX, its tree on Windows. */
function endTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(-child.pid, "SIGTERM");
  } catch {
    // The group is gone already, or was never made: the command itself is ended.
    child.kill();
  }
}

/** What one of Perry's commands (perryCommand) is run with. */
function commandEnv(home, command) {
  const env = { ...process.env, PERRY_HOME: home };
  delete env.ELECTRON_RUN_AS_NODE;
  Object.assign(env, command[2] ?? {});
  // The default home is left unnamed, so the service it installs is the usual one.
  if (!process.env.PERRY_HOME) delete env.PERRY_HOME;
  return env;
}

/**
 * Perry turned off, as the app quits: `perry stop --quit`, on its own from here on, so neither waits for the other. One
 * from before --quit only stops.
 */
export function quitPerry({ repo, home }) {
  // On Windows the release in use is run without its launcher: cmd.exe, on its own, has no console, and the Node it
  // starts would open one on screen.
  const direct = process.platform === "win32" && launcherCheckout(home) === null && existsSync(join(currentDir(home), "scripts", "perry.mjs"));
  const command = perryCommand({ repo, home, args: ["stop", "--keep-pet", "--quit"], direct });
  if (!command) return;
  // Not in the app's folder: an AppImage's is a mount that goes with the app.
  spawn(command[0], command[1], { cwd: home, env: commandEnv(home, command), windowsHide: true, windowsVerbatimArguments: command[0].endsWith("cmd.exe"), stdio: "ignore", detached: true })
    .on("error", () => { /* the app is going; Perry is left running */ }).unref();
}

/** What a command printed, without its colours. */
// eslint-disable-next-line no-control-regex
const plain = (said) => said.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

/** What `perry start` said this computer lacks (Node, a free port), or undefined. */
export const lacks = (said) => /^\s*(Perry needs .+)$/m.exec(plain(said))?.[1];

/**
 * One of Perry's own commands run for the owner, from the tray (start, stop, update, doctor, logs), so nobody
 * opens a terminal. Resolves with how it went and the last `lines` of what it said, with `needs` when it said what this
 * computer lacks (scripts/perry.ts, start); `signal` ends it. Its PATH is this app's, which a desktop keeps short: the
 * command looks for the owner's itself (scripts/path.ts).
 */
export function runPerry({ repo, home, signal, args = ["start"], timeoutMs = START_TIMEOUT_MS, lines = 6, kept = OUTPUT_KEPT }) {
  const command = perryCommand({ repo, home, args });
  if (!command) {
    const needs = "Some of Perry's files are missing from this computer. Install Perry again, then try again.";
    return Promise.resolve({ ok: false, output: needs, needs });
  }
  return new Promise((resolve) => {
    let output = "";
    let done = false;
    // A group of its own (POSIX), so giving up ends what it started too: `perry update`'s install and build.
    const child = spawn(command[0], command[1], { cwd: repo, env: commandEnv(home, command), windowsHide: true, windowsVerbatimArguments: command[0].endsWith("cmd.exe"), stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    const keep = (chunk) => { output = `${output}${chunk}`.slice(-kept); };
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      child.stdout.off("data", keep);
      child.stderr.off("data", keep);
      // Anything Perry left running holds these pipes; they are let go.
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      const said = plain(output).trim();
      resolve({ ok, output: said.split(/\r?\n/).slice(-lines).join("\n"), needs: ok ? undefined : lacks(said) });
    };
    const stop = () => { endTree(child); finish(false); };
    const timer = setTimeout(stop, timeoutMs);
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.once("error", (error) => { keep(error.message); finish(false); });
    child.once("exit", (code) => finish(code === 0));
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
  });
}
