/**
 * Which Perry the desktop app talks to, with what key, and the few things it
 * asks of it outside the live queries (live.js): whether it is up, whether it
 * is still the one this computer paired with, pairing, and starting it.
 *
 * On Perry's own computer: the checkout's .env.local, as the pet and the CLI
 * find it (checkoutOf, for an installed app). On another computer: the device key it got for a pairing code
 * (devices:redeem), kept in desktop.json in Perry's folder with the server's
 * address and id. The owner key never leaves Perry's computer.
 *
 * Nothing here logs a key, a keyed address or a response body.
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

const DEFAULT_PORT = "7377";
/** The lowest server API this app can pair with (GET /api/version). */
const API_VERSION = 1;
const START_TIMEOUT_MS = 90_000;
const OUTPUT_KEPT = 4000;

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
      mkdirSync(home, { recursive: true });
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
  const isCheckout = (dir) => existsSync(join(dir, "scripts", "perry.ts"));
  if (isCheckout(repo)) return repo;
  try {
    const named = /--cwd "([^"]+)"/.exec(readFileSync(launcherFile(home, platform), "utf8"))?.[1];
    if (named && isCheckout(named)) return named;
  } catch {
    // No launcher: Perry was never set up on this computer.
  }
  return repo;
}

export function envFile(repo) {
  const values = {};
  const file = join(repo, ".env.local");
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
    return { mode: "paired", base: state.server, key: state.key, serverId: state.serverId ?? null };
  }
  const file = envFile(checkoutOf({ repo, home }));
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

async function getJson(fetch, url, signal) {
  const response = await fetch(url, { signal: AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])]), cache: "no-store", redirect: "error" });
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

/** { apiVersion, serverId, ... }, or null when the server has no /api/version (an older Perry) or can't be reached. */
export async function serverVersion(fetch, base, signal) {
  try {
    const { status, body } = await getJson(fetch, `${base}/api/version`, signal);
    return status === 200 && body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

/**
 * Whether the key may be sent: Perry answers, and for a paired computer, it is
 * the same Perry (another one at that address never sees the key).
 * "ok" | "down" | "other"
 */
export async function reachable(fetch, connection, signal) {
  if (!await healthy(fetch, connection.base, signal)) return "down";
  if (connection.mode !== "paired" || !connection.serverId) return "ok";
  const version = await serverVersion(fetch, connection.base, signal);
  if (!version) return "down";
  return version.serverId === connection.serverId ? "ok" : "other";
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

/** A pairing code traded for this computer's own device key. Throws with what the owner should read. */
export async function pair(fetch, home, { address, code, appVersion }) {
  const server = serverOrigin(address);
  if (!server) throw new Error("That isn't an address. It looks like http://192.168.1.20:7377 or https://name.ts.net.");
  const typed = String(code ?? "").trim();
  if (!typed) throw new Error("Enter the pairing code.");
  const version = await serverVersion(fetch, server);
  if (!version) {
    if (await healthy(fetch, server)) throw new Error("Update Perry on your main computer, then pair again: it is too old for the desktop app.");
    throw new Error(`Perry didn't answer at ${server}. Is it running there, and is this computer on the same network or Tailscale?`);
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
  if (typeof paired?.key !== "string") throw new Error(paired?.error ?? answer?.error ?? "Perry did not pair this computer.");
  state.save({ server, key: paired.key, serverId: version.serverId });
  return { server };
}

export const unpair = (home) => desktopState(home).save({ server: undefined, key: undefined, serverId: undefined });

/** Perry's own command for this home (written by `perry setup`), else Bun running this checkout's CLI; `args` what it is asked. */
export function perryCommand({ repo, home, env = process.env, platform = process.platform, args = ["start"] }) {
  const launcher = launcherFile(home, platform);
  if (existsSync(launcher)) {
    return platform === "win32" ? [env.COMSPEC || "cmd.exe", ["/d", "/s", "/c", `""${launcher}" ${args.join(" ")}"`]] : [launcher, args];
  }
  const script = join(repo, "scripts", "perry.ts");
  if (!existsSync(script)) return null;
  const own = join(homedir(), ".bun", "bin", platform === "win32" ? "bun.exe" : "bun");
  return [env.PERRY_BUN || (existsSync(own) ? own : "bun"), ["--cwd", repo, script, ...args]];
}

/** `perry start`, for the "Perry isn't running" screen. Resolves with how it went; `signal` ends it. */
export const startPerry = ({ repo, home, signal }) => runPerry({ repo, home, signal });

/**
 * One of Perry's own commands run for the owner, from the tray (start, stop, update, doctor, logs), so nobody
 * opens a terminal. Resolves with how it went and the last `lines` of what it said; `signal` ends it.
 */
export function runPerry({ repo, home, signal, args = ["start"], timeoutMs = START_TIMEOUT_MS + 30_000, lines = 6, kept = OUTPUT_KEPT }) {
  const command = perryCommand({ repo, home, args });
  if (!command) return Promise.resolve({ ok: false, output: "Perry isn't installed on this computer." });
  return new Promise((resolve) => {
    const env = { ...process.env, PERRY_HOME: home };
    delete env.ELECTRON_RUN_AS_NODE;
    // The default home is left unnamed, so the service it installs is the usual one.
    if (!process.env.PERRY_HOME) delete env.PERRY_HOME;
    let output = "";
    let done = false;
    const child = spawn(command[0], command[1], { cwd: repo, env, windowsHide: true, windowsVerbatimArguments: command[0].endsWith("cmd.exe"), stdio: ["ignore", "pipe", "pipe"] });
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
      // eslint-disable-next-line no-control-regex
      resolve({ ok, output: output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim().split(/\r?\n/).slice(-lines).join("\n") });
    };
    const stop = () => { child.kill(); finish(false); };
    const timer = setTimeout(stop, timeoutMs);
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.once("error", (error) => { keep(error.message); finish(false); });
    child.once("exit", (code) => finish(code === 0));
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
  });
}
