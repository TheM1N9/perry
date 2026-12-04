/**
 * An https address for Perry that a phone and other computers can reach from
 * anywhere, over the owner's own Tailscale network. `tailscale serve` answers
 * https://<computer>.<tailnet>.ts.net on port 443 and passes it to Perry on
 * 127.0.0.1, so Perry itself stays on this computer alone, and only the
 * tailnet's devices get in (never the internet: that would be Funnel).
 *
 * Settings → Devices turns it on and off (convex/network.ts), as `perry remote`
 * does (scripts/remote.ts). What Perry set is noted in ~/.perry/remote.json;
 * an address the owner set up themselves is shown, and left alone by off.
 *
 * Every Tailscale call is asynchronous: the dashboard's server runs this, and
 * `tailscale serve` can wait half a minute.
 */
import { execFile } from "node:child_process";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "../runner/home";

const RECORD = join(HOME, "remote.json");
type Remote = { url: string; host: string; target: string };

type TailscaleStatus = { BackendState?: string; Self?: { DNSName?: string }; CertDomains?: string[] | null };
type ServeConfig = {
  TCP?: Record<string, { HTTPS?: boolean }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string; Path?: string; Text?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
};

/** Where it worked, or why not: `problem` for the owner, `fix` what to do about it, `detail` what Tailscale said. */
export type RemoteResult =
  | { ok: true; url: string; already: boolean; ours: boolean }
  /** `command`: what only the owner can run (it needs their password), for the dashboard to offer to copy. */
  | { ok: false; problem: string; fix?: string; detail?: string; command?: string };

/** What taking it away did. */
export type RemoteOff = { ok: boolean; message: string; fix?: string; detail?: string };

/** Whether there is an address, for Settings and `perry status`. */
export type RemoteState = {
  installed: boolean;
  connected: boolean;
  /** Perry's https address, while Tailscale serves Perry there. */
  url: string | null;
  /** Perry set it up (remote.json), so off may take it away. */
  ours: boolean;
  /** An address Perry set up that no longer reaches it. */
  stale: string | null;
};

const target = (port: number) => `http://127.0.0.1:${port}`;
/** The same place, however it was typed. */
const isPerry = (proxy: string | undefined, to: string) => proxy?.replace("//localhost:", "//127.0.0.1:").replace(/\/+$/, "") === to;

type Ran = { ok: boolean; output: string; timedOut: boolean };

function runOnce(place: string, args: string[], timeout: number): Promise<Ran | null> {
  return new Promise((resolve) => {
    execFile(/*turbopackIgnore: true*/ place, args, { encoding: "utf8", timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT") return resolve(null);
      const timedOut = Boolean(error && (error as { killed?: boolean }).killed && (error as { signal?: string }).signal === "SIGTERM");
      resolve({ ok: !error, timedOut, output: `${stdout ?? ""}${stderr ?? ""}`.trim() || (error?.message ?? "") });
    });
  });
}

/** The CLI on PATH, else where Tailscale's own apps keep it. Null when there is none. */
async function tailscale(args: string[], timeout = 15_000): Promise<Ran | null> {
  const places = ["tailscale",
    ...(process.platform === "darwin" ? ["/Applications/Tailscale.app/Contents/MacOS/Tailscale"] : []),
    ...(process.platform === "win32" ? [join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe")] : [])];
  for (const place of places) {
    const ran = await runOnce(place, args, timeout);
    if (ran) return ran;
  }
  return null;
}

async function json<T>(args: string[], timeout?: number): Promise<{ value?: T; output: string } | null> {
  const ran = await tailscale(args, timeout);
  if (!ran) return null;
  // Warnings, such as a client and daemon of different versions, can come before the JSON.
  const start = ran.output.indexOf("{");
  if (ran.ok && start >= 0) {
    try { return { value: JSON.parse(ran.output.slice(start, ran.output.lastIndexOf("}") + 1)) as T, output: ran.output }; }
    catch { return { output: ran.output }; }
  }
  return { output: ran.output };
}

/** Note what Perry set, all at once: a write that fails part way leaves the earlier note as it was. */
function save(remote: Remote): void {
  const temporary = `${RECORD}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(remote, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, RECORD);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function record(): Remote | null {
  try {
    const saved = JSON.parse(readFileSync(RECORD, "utf8")) as Partial<Remote>;
    return saved.url && saved.host && saved.target ? saved as Remote : null;
  } catch { return null; }
}

const hostOf = (status: TailscaleStatus) => status.Self?.DNSName?.replace(/\.$/, "") ?? "";
const handlers = (serve: ServeConfig, host: string) => serve.Web?.[`${host}:443`]?.Handlers ?? {};

/** Whether Tailscale's requests, which go to 127.0.0.1, reach a server listening at `host`. */
export const takesLoopback = (host: string) => ["127.0.0.1", "localhost", "0.0.0.0", "::", "[::]"].includes(host) || host.startsWith("127.");

/** Serve Perry, on `port`, at this computer's Tailscale name. `host` is where Perry listens. */
export async function remoteOn({ port, host }: { port: number; host: string }): Promise<RemoteResult> {
  const status = await json<TailscaleStatus>(["status", "--json"]);
  if (!status) return { ok: false, problem: "Tailscale is not installed on this computer.", fix: "Install it from https://tailscale.com/download, and sign in on this computer and on your phone." };
  if (!status.value) return { ok: false, problem: "Tailscale is installed but not answering.", fix: "Open Tailscale on this computer, then try again.", detail: status.output };
  const state = status.value.BackendState;
  if (state !== "Running") {
    return { ok: false, problem: state === "NeedsLogin" ? "Tailscale is signed out on this computer." : `Tailscale is not connected (${state ?? "unknown state"}).`, fix: "Open Tailscale on this computer, sign in and connect, then try again." };
  }
  const name = hostOf(status.value);
  if (!name || !status.value.CertDomains?.includes(name)) {
    return { ok: false, problem: "Your tailnet has no HTTPS certificates turned on, which the address needs.", fix: "Turn on MagicDNS and HTTPS Certificates at https://login.tailscale.com/admin/dns, then try again." };
  }
  // Tailscale passes requests to 127.0.0.1, which only these listeners take (::1 alone, or one LAN address, does not).
  if (!takesLoopback(host)) {
    return { ok: false, problem: `Perry listens only at ${host}, and Tailscale passes requests to 127.0.0.1.`, fix: "Turn “Let other devices reach Perry” off and on again, so Perry listens on every address, then try again." };
  }
  const serving = await json<ServeConfig>(["serve", "status", "--json"]);
  if (!serving?.value) return { ok: false, problem: "Could not read what Tailscale already serves, so nothing was changed.", detail: serving?.output };
  const url = `https://${name}`;
  if (serving.value.AllowFunnel?.[`${name}:443`]) {
    return { ok: false, problem: "Port 443 here is open to the whole internet (Tailscale Funnel), so Perry was not put there.", fix: "Turn Funnel off for port 443 in Tailscale first." };
  }
  const root = handlers(serving.value, name)["/"];
  const ours = record();
  if (isPerry(root?.Proxy, target(port))) return { ok: true, url, already: true, ours: Boolean(ours) };
  const port443 = serving.value.TCP?.["443"];
  // Only an address Perry set itself is replaced, as after its port changed.
  if ((port443 && !port443.HTTPS) || (root && !(ours && isPerry(root.Proxy, ours.target)))) {
    return { ok: false, problem: "Port 443 on this computer's Tailscale name already serves something else, so Perry left it alone.",
      detail: `It serves ${root?.Proxy ?? root?.Path ?? (root?.Text !== undefined ? "a text" : "a TCP forward")}.` };
  }
  // Noted before Tailscale is changed, so off can always take it away again; if it can't be noted, nothing is changed.
  try {
    save({ url, host: name, target: target(port) });
  } catch (error) {
    return { ok: false, problem: `Perry could not note the address in ${RECORD}, so nothing was changed.`, detail: error instanceof Error ? error.message : String(error) };
  }
  // Where HTTPS is not yet allowed for serve, the command prints a link and waits for it: it is not left waiting.
  const set = (await tailscale(["serve", "--bg", "--https=443", target(port)], 30_000))!;
  if (!set.ok) {
    // Back to what was noted before: an earlier address of Perry's, or none.
    if (ours) save(ours);
    else rmSync(RECORD, { force: true });
    const denied = process.platform === "linux" && /access denied|permission/i.test(set.output);
    return {
      ok: false,
      problem: set.timedOut ? "Tailscale is waiting for you to allow this." : "Tailscale would not set up the address.",
      fix: set.timedOut ? "Follow what Tailscale says below, then try again."
        : denied ? "On Linux, Tailscale lets only an allowed account change this. Allowing yours takes your password once, so Perry can't do it for you: copy the command, paste it into Terminal and enter your password, then choose “I've done it”." : undefined,
      ...(denied && !set.timedOut ? { command: "sudo tailscale set --operator=$USER" } : {}),
      detail: set.output,
    };
  }
  return { ok: true, url, already: false, ours: true };
}

/** Take away what Perry set, and nothing else. */
export async function remoteOff(): Promise<RemoteOff> {
  const ours = record();
  if (!ours) return { ok: true, message: "Perry has not set up a remote address, so nothing was changed." };
  const status = await json<TailscaleStatus>(["status", "--json"]);
  if (!status) {
    rmSync(RECORD, { force: true });
    return { ok: true, message: "Tailscale is no longer installed, so there is nothing left to take away." };
  }
  const serving = status.value?.BackendState === "Running" ? await json<ServeConfig>(["serve", "status", "--json"]) : null;
  if (!serving?.value) return { ok: false, message: `Tailscale is not connected, so ${ours.url} could not be taken away.`, fix: "Connect Tailscale, then try again." };
  const mounts = handlers(serving.value, ours.host);
  if (!isPerry(mounts["/"]?.Proxy, ours.target)) {
    rmSync(RECORD, { force: true });
    return { ok: true, message: `${ours.url} no longer points at Perry, so Tailscale was left as it is.` };
  }
  // Paths the owner added to the same port stay: then only Perry's, the root, goes.
  const set = (await tailscale(["serve", "--https=443", ...(Object.keys(mounts).length > 1 ? ["--set-path=/"] : []), "off"], 30_000))!;
  if (!set.ok) return { ok: false, message: "Tailscale would not take the address away.", detail: set.output };
  rmSync(RECORD, { force: true });
  return { ok: true, message: `${ours.url} no longer reaches Perry.` };
}

/** Whether Tailscale serves Perry, on `port`, now. */
export async function remoteState(port: number, timeout = 5_000): Promise<RemoteState> {
  const ours = record();
  const status = await json<TailscaleStatus>(["status", "--json"], timeout);
  const connected = status?.value?.BackendState === "Running";
  let url: string | null = null;
  if (connected) {
    const name = hostOf(status!.value!);
    const serving = (await json<ServeConfig>(["serve", "status", "--json"], timeout))?.value;
    if (serving && isPerry(handlers(serving, name)["/"]?.Proxy, target(port))) url = `https://${name}`;
  }
  return { installed: Boolean(status), connected, url, ours: Boolean(ours), stale: !url && ours ? ours.url : null };
}
