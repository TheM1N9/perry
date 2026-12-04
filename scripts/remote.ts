/**
 * `perry remote`: an https address for Perry that your phone and other computers
 * can reach from anywhere, over your own Tailscale network. `tailscale serve`
 * answers https://<computer>.<tailnet>.ts.net on port 443 and passes it to
 * Perry on 127.0.0.1, so Perry itself stays on this computer alone, and only
 * your tailnet's devices get in (never the internet: that would be Funnel).
 *
 *   perry remote       set it up, or say where it is
 *   perry remote off   take away what Perry set, and nothing else
 *
 * What Perry set is noted in ~/.perry/remote.json; an address you set up
 * yourself is shown, and left alone by `off`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NETWORK_ACCESS_HINT } from "../convex/lib/devices";
import { HOME } from "../runner/home";
import { bold, dim, green, red, yellow } from "./lib";
import { dashboardUp, HOST, PORT } from "./perry";

const RECORD = join(HOME, "remote.json");
type Remote = { url: string; host: string; target: string };

type TailscaleStatus = { BackendState?: string; Self?: { DNSName?: string }; CertDomains?: string[] | null };
type ServeConfig = {
  TCP?: Record<string, { HTTPS?: boolean }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string; Path?: string; Text?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
};

const say = (text = "") => console.log(text);
const target = () => `http://127.0.0.1:${PORT}`;
/** The same place, however it was typed. */
const isPerry = (proxy: string | undefined, to = target()) => proxy?.replace("//localhost:", "//127.0.0.1:").replace(/\/+$/, "") === to;

/** The CLI on PATH, else where Tailscale's own apps keep it. Null when there is none. */
function tailscale(args: string[], timeout = 15_000): { ok: boolean; output: string; timedOut: boolean } | null {
  const places = ["tailscale",
    ...(process.platform === "darwin" ? ["/Applications/Tailscale.app/Contents/MacOS/Tailscale"] : []),
    ...(process.platform === "win32" ? [join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe")] : [])];
  for (const place of places) {
    const ran = spawnSync(place, args, { encoding: "utf8", timeout, windowsHide: true });
    const code = (ran.error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") continue;
    return { ok: ran.status === 0, timedOut: code === "ETIMEDOUT", output: `${ran.stdout ?? ""}${ran.stderr ?? ""}`.trim() || ran.error?.message || "" };
  }
  return null;
}

function json<T>(args: string[], timeout?: number): { value?: T; output: string } | null {
  const ran = tailscale(args, timeout);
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

/** Why there is no https address, and the way in without one. */
function without(why: string, next?: string): false {
  say(`\n  ${red(why)}`);
  if (next) say(`  ${next}`);
  say(dim(`\n  Without an https address, your own network still works, unencrypted: ${NETWORK_ACCESS_HINT}\n`));
  return false;
}

/** Whether the address answers from here. The first https visit waits while Tailscale gets the certificate, so it is given a minute. */
async function check(url: string) {
  if (!await dashboardUp()) {
    say(yellow(`  Perry is not running, so there is nothing behind the address yet: ${bold("perry start")}`));
    return;
  }
  say(dim("  Checking the address. The first time, Tailscale gets its certificate, which can take up to a minute…"));
  try {
    const response = await fetch(`${url}/api/backend/http/health`, { signal: AbortSignal.timeout(60_000), redirect: "error" });
    if (!response.ok) throw new Error(`it answered ${response.status}`);
    say(`  ${green("Checked:")} Perry answers there.`);
  } catch (error) {
    // Node says why in the cause; Bun, which runs perry, in the error itself.
    const failed = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const said = failed instanceof Error ? `${(failed as NodeJS.ErrnoException).code ?? ""} ${failed.message}`.trim() : String(failed);
    const why = error instanceof Error && error.name === "TimeoutError" ? "no answer within a minute"
      : /ENOTFOUND|EAI_AGAIN/.test(said) ? "this computer can't look the name up; check that MagicDNS is on and Tailscale's DNS is in use here"
        : said;
    say(yellow(`  This computer could not reach it yet: ${why}. Try the address from your phone in a minute.`));
  }
}

async function on(): Promise<boolean> {
  const status = json<TailscaleStatus>(["status", "--json"]);
  if (!status) return without("Tailscale is not installed on this computer.", `Install it from https://tailscale.com/download, sign in here and on your phone, then run ${bold("perry remote")} again.`);
  if (!status.value) return without("Tailscale is installed but not answering. Start it, then try again.", dim(status.output));
  const state = status.value.BackendState;
  if (state !== "Running") {
    return without(state === "NeedsLogin" ? "Tailscale is signed out on this computer." : `Tailscale is not connected (${state ?? "unknown state"}).`,
      `Sign in and connect (${bold("tailscale up")}, or its app), then run ${bold("perry remote")} again.`);
  }
  const host = hostOf(status.value);
  if (!host || !status.value.CertDomains?.includes(host)) {
    return without("Your tailnet has no HTTPS certificates turned on, which the address needs.",
      `Turn on MagicDNS and HTTPS Certificates at https://login.tailscale.com/admin/dns, then run ${bold("perry remote")} again.`);
  }
  // Tailscale passes requests to 127.0.0.1, which only these listeners take (::1 alone, or one LAN address, does not).
  if (!["127.0.0.1", "localhost", "0.0.0.0", "::", "[::]"].includes(HOST) && !HOST.startsWith("127.")) {
    return without(`Perry listens only at ${HOST}, and Tailscale passes requests to 127.0.0.1.`, "Remove PERRY_HOST from .env.local (or set it to 0.0.0.0), run perry stop and perry start, then try again.");
  }
  const serving = json<ServeConfig>(["serve", "status", "--json"]);
  if (!serving?.value) return without("Could not read what Tailscale already serves, so nothing was changed.", dim(serving?.output ?? ""));
  const url = `https://${host}`;
  if (serving.value.AllowFunnel?.[`${host}:443`]) {
    return without("Port 443 here is open to the whole internet (Tailscale Funnel), so Perry was not put there.", `Turn that off first: ${bold("tailscale funnel --https=443 off")}`);
  }
  const root = handlers(serving.value, host)["/"];
  const ours = record();
  if (isPerry(root?.Proxy)) {
    say(`\n  Perry is already at ${bold(url)} ${dim(ours ? "(set up by perry remote)" : "(set up outside Perry, which leaves it as it is)")}`);
  } else {
    const port443 = serving.value.TCP?.["443"];
    // Only an address Perry set itself is replaced, as after its port changed.
    if ((port443 && !port443.HTTPS) || (root && !(ours && isPerry(root.Proxy, ours.target)))) {
      return without("Port 443 on this computer's Tailscale name already serves something else, so Perry left it alone.",
        `${dim(`It serves ${root?.Proxy ?? root?.Path ?? (root?.Text !== undefined ? "a text" : "a TCP forward")}.`)} See ${bold("tailscale serve status")}.`);
    }
    // Noted before Tailscale is changed, so perry remote off can always take it away again; if it can't be noted, nothing is changed.
    const saved = { url, host, target: target() } satisfies Remote;
    try {
      save(saved);
    } catch (error) {
      return without(`Perry could not note the address in ${RECORD}, so nothing was changed.`, dim(error instanceof Error ? error.message : String(error)));
    }
    // Where HTTPS is not yet allowed for serve, the command prints a link and waits for it: it is not left waiting.
    const set = tailscale(["serve", "--bg", "--https=443", target()], 30_000)!;
    if (!set.ok) {
      // Back to what was noted before: an earlier address of Perry's, or none.
      if (ours) save(ours);
      else rmSync(RECORD, { force: true });
      return without(set.timedOut ? "Tailscale is waiting for you to allow this. Follow what it says below, then run perry remote again." : "Tailscale would not set up the address.",
        `${dim(set.output)}${process.platform === "linux" && /access denied|permission/i.test(set.output) ? `\n  To let your user do this: ${bold("sudo tailscale set --operator=$USER")}` : ""}`);
    }
    say(`\n  ${green("Perry is at")} ${bold(url)}`);
  }
  say(dim("  Only devices signed in to your Tailscale network can open it. perry remote off takes it away."));
  await check(url);
  say("");
  return true;
}

function off(): boolean {
  const ours = record();
  if (!ours) {
    say(`\n  Perry has not set up a remote address, so nothing was changed. ${dim("tailscale serve status shows what Tailscale serves.")}\n`);
    return true;
  }
  const status = json<TailscaleStatus>(["status", "--json"]);
  if (!status) {
    rmSync(RECORD, { force: true });
    say(`\n  Tailscale is no longer installed, so there is nothing left to take away.\n`);
    return true;
  }
  const serving = status.value?.BackendState === "Running" ? json<ServeConfig>(["serve", "status", "--json"]) : null;
  if (!serving?.value) {
    say(`\n  ${red(`Tailscale is not connected, so ${ours.url} could not be taken away.`)} Connect it, then run ${bold("perry remote off")} again.\n`);
    return false;
  }
  const mounts = handlers(serving.value, ours.host);
  if (!isPerry(mounts["/"]?.Proxy, ours.target)) {
    rmSync(RECORD, { force: true });
    say(`\n  ${ours.url} no longer points at Perry, so Tailscale was left as it is.\n`);
    return true;
  }
  // Paths you added to the same port stay: then only Perry's, the root, goes.
  const set = tailscale(["serve", "--https=443", ...(Object.keys(mounts).length > 1 ? ["--set-path=/"] : []), "off"], 30_000)!;
  if (!set.ok) {
    say(`\n  ${red("Tailscale would not take the address away.")}\n  ${dim(set.output)}\n`);
    return false;
  }
  rmSync(RECORD, { force: true });
  say(`\n  ${green("Done.")} ${ours.url} no longer reaches Perry.\n`);
  return true;
}

export async function remote(args: string[]): Promise<boolean> {
  if (args[0] === "off") return off();
  if (args.length) {
    say("  perry remote       an https address for your phone and other computers, over Tailscale");
    say("  perry remote off   take it away again");
    return false;
  }
  return on();
}

/** What `perry status` says about the address; null when there is none and Perry set none. */
export function remoteLine(): string | null {
  const ours = record();
  const status = json<TailscaleStatus>(["status", "--json"], 5_000);
  if (status?.value?.BackendState === "Running") {
    const host = hostOf(status.value);
    const serving = json<ServeConfig>(["serve", "status", "--json"], 5_000)?.value;
    if (serving && isPerry(handlers(serving, host)["/"]?.Proxy)) return `https://${host} ${dim("(Tailscale)")}`;
  }
  return ours ? yellow(`${ours.url} is not reaching Perry now; perry remote sets it up again`) : null;
}
