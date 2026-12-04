/**
 * `perry remote`: an https address for Perry that your phone and other computers
 * can reach from anywhere, over your own Tailscale network (lib/tailscale-serve.ts,
 * which Settings → Devices uses too).
 *
 *   perry remote       set it up, or say where it is
 *   perry remote off   take away what Perry set, and nothing else
 */
import { NETWORK_ACCESS_HINT } from "../convex/lib/devices";
import { remoteOff, remoteOn, remoteState } from "../lib/tailscale-serve";
import { bold, dim, green, red, yellow } from "./lib";
import { dashboardUp, HOST, PORT } from "./perry";

const say = (text = "") => console.log(text);

/** Why there is no https address, and the way in without one. */
function without(why: string, next?: string, detail?: string): false {
  say(`\n  ${red(why)}`);
  if (next) say(`  ${next}`);
  if (detail) say(`  ${dim(detail)}`);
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
  const result = await remoteOn({ port: PORT, host: HOST });
  if (!result.ok) return without(result.problem, result.fix && `${result.fix}${/try again\.$/.test(result.fix) ? "" : ` Then run ${bold("perry remote")} again.`}`, result.detail);
  say(result.already
    ? `\n  Perry is already at ${bold(result.url)} ${dim(result.ours ? "(set up by perry remote)" : "(set up outside Perry, which leaves it as it is)")}`
    : `\n  ${green("Perry is at")} ${bold(result.url)}`);
  say(dim("  Only devices signed in to your Tailscale network can open it. perry remote off takes it away."));
  await check(result.url);
  say("");
  return true;
}

async function off(): Promise<boolean> {
  const result = await remoteOff();
  say(`\n  ${result.ok ? result.message.endsWith("no longer reaches Perry.") ? `${green("Done.")} ${result.message}` : result.message : red(result.message)}`);
  if (result.fix) say(`  ${result.fix}`);
  if (result.detail) say(`  ${dim(result.detail)}`);
  say("");
  return result.ok;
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
export async function remoteLine(): Promise<string | null> {
  const state = await remoteState(PORT);
  if (state.url) return `${state.url} ${dim("(Tailscale)")}`;
  return state.stale ? yellow(`${state.stale} is not reaching Perry now; perry remote sets it up again`) : null;
}
