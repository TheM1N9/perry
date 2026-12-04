import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { join } from "node:path";
import { v } from "convex/values";
import { ArgumentError } from "../server/validate";
import { PATHS } from "../runner/home";
import { remoteOff, remoteOn, remoteState, type RemoteOff, type RemoteResult, type RemoteState } from "../lib/tailscale-serve";
import { action } from "./_generated/server";
import { assertDashboardKey } from "./lib/auth";
import { listensOnNetwork, perryPort, reachableAddresses } from "./lib/devices";
import { supervised, supervisorBehind } from "./updates";

/**
 * Who can reach Perry, from Settings → Devices, in place of editing
 * .env.local and running commands:
 *
 * - "Let other devices reach Perry": PERRY_HOST in .env.local, 0.0.0.0 or
 *   127.0.0.1, as `perry setup` writes it. The server cannot move itself to
 *   another address, so it asks `perry run` (restart-request.json) to start it
 *   again there (scripts/perry.ts); the runner keeps going. Every call still
 *   needs a key: the owner's, a device's or a runner's (server/devices.ts).
 *   Where it listens is read from the server as it is bound, not from
 *   PERRY_HOST: a `perry run` from before the update that brought this page
 *   may have started it elsewhere, and can't start it again on request, so
 *   the page asks for Perry to be restarted instead (updates.ts, supervisorBehind).
 * - "Reach Perry from anywhere": `tailscale serve` (lib/tailscale-serve.ts),
 *   https over the owner's own tailnet, with Perry staying on 127.0.0.1.
 *
 * Changing either is the owner's alone: a paired device is refused both
 * (server/devices.ts DEVICE_DENIED), as a lost phone must not open Perry up.
 */

/** The dashboard's server runs in the checkout: `perry run` starts it there. */
const ENV_FILE = () => join(process.cwd(), ".env.local");
const LINE = /^[ \t]*(?:export[ \t]+)?PERRY_HOST[ \t]*=.*$/gm;

export type NetworkView = {
  /** Other devices can reach Perry: it listens beyond this computer, as the server is bound now. */
  network: boolean;
  /** Where it is set to listen (PERRY_HOST), which a restart starts it on. */
  host: string;
  /** Whether `host` lets other devices in: when it differs from `network`, Perry needs a restart to match it. */
  wantsNetwork: boolean;
  /** `perry run` is older than this page, so only restarting Perry moves him (updates.ts, supervisorBehind). */
  supervisorBehind: boolean;
  /** PERRY_HOST comes from the environment that starts Perry, so Settings can't change it. */
  fromEnvironment: boolean;
  /** `perry run` is there to start the server again. */
  supervised: boolean;
  /** A restart asked for and not picked up yet: when. */
  restartAskedAt: number | null;
  /** Where another device on the network finds Perry, while it listens there. */
  addresses: string[];
};

/** An action, not a query: what it reads (this process's address, a file) changes outside the database, and the page asks again. */
export const status = action({
  args: { key: v.string() },
  handler: async (_ctx, args): Promise<NetworkView> => {
    assertDashboardKey(args.key);
    const host = configuredHost();
    const network = await listening();
    let restartAskedAt: number | null = null;
    try { restartAskedAt = existsSync(PATHS.restartRequest) ? statSync(PATHS.restartRequest).mtimeMs : null; } catch { /* taken by `perry run` meanwhile: none */ }
    return {
      network, host, wantsNetwork: listensOnNetwork(host), supervisorBehind: supervisorBehind(),
      fromEnvironment: process.env.PERRY_HOST_SOURCE === "environment",
      supervised: supervised(),
      restartAskedAt,
      addresses: network ? reachableAddresses().map(({ address }) => `http://${address}:${perryPort()}`) : [],
    };
  },
});

/** Where Perry is set to listen when next started: PERRY_HOST from the environment that starts him, else .env.local's, as scripts/perry.ts reads it. */
function configuredHost(): string {
  if (process.env.PERRY_HOST_SOURCE === "environment") return process.env.PERRY_HOST?.trim() || "127.0.0.1";
  let text = "";
  try { text = readFileSync(/*turbopackIgnore: true*/ ENV_FILE(), "utf8"); } catch { /* no .env.local: the default */ }
  return [...text.matchAll(/^[ \t]*(?:export[ \t]+)?PERRY_HOST[ \t]*=(.*)$/gm)].at(-1)?.[1]?.trim() || "127.0.0.1";
}

/**
 * Whether this server can be reached beyond this computer as it is bound now:
 * connecting to this computer's own network address, as another device would.
 * Without one (no network), PERRY_HOST as it was started with says.
 */
function listening(): Promise<boolean> {
  const started = process.env.PERRY_HOST?.trim() || "127.0.0.1";
  const fallback = listensOnNetwork(started);
  // Started on one address of this computer's own, that one; otherwise its first.
  const address = fallback && !/^(0\.0\.0\.0|::|\[::\])$/.test(started) ? started.replace(/^\[|\]$/g, "") : reachableAddresses()[0]?.address;
  if (!address) return Promise.resolve(fallback);
  return new Promise((done) => {
    const socket = connect({ host: address, port: perryPort() });
    const end = (value: boolean) => { clearTimeout(timer); socket.destroy(); done(value); };
    const timer = setTimeout(() => end(fallback), 1500);
    socket.once("connect", () => end(true));
    socket.once("error", (error: NodeJS.ErrnoException) => end(error.code === "ECONNREFUSED" ? false : fallback));
  });
}

/** PERRY_HOST set in .env.local, all at once, the rest of the file as it was. */
function writeHost(host: string) {
  const file = ENV_FILE();
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  // The first PERRY_HOST line is changed and any later one dropped (the last would win when read).
  let seen = false;
  const next = LINE.test(text)
    ? text.replace(LINE, () => seen ? "\u0000" : (seen = true, `PERRY_HOST=${host}`)).replace(/\u0000\r?\n?/g, "")
    : `${text}${text && !text.endsWith("\n") ? "\n" : ""}PERRY_HOST=${host}\n`;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, next, { mode: 0o600, flag: "wx", flush: true });
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}

/**
 * "Let other devices reach Perry", on or off: .env.local, then the server started again on it. `restartPerry`:
 * `perry run` can't do that (supervisorBehind), so the page asks for Perry to be restarted, which starts it there.
 */
export const setAccess = action({
  args: { key: v.string(), on: v.boolean() },
  handler: async (_ctx, args): Promise<{ restarting: boolean; restartPerry?: boolean }> => {
    assertDashboardKey(args.key);
    if (process.env.PERRY_HOST_SOURCE === "environment") {
      throw new ArgumentError("PERRY_HOST is set in the environment that starts Perry, so it can't be changed from here.");
    }
    if (!supervised()) throw new ArgumentError("Perry can only restart himself when he runs in the background. Start him from the Perry app on this computer, then try again.");
    const host = args.on ? "0.0.0.0" : "127.0.0.1";
    writeHost(host);
    // Already so; only the file is brought in line.
    if (await listening() === args.on) return { restarting: false };
    if (supervisorBehind()) return { restarting: false, restartPerry: true };
    writeFileSync(PATHS.restartRequest, `${JSON.stringify({ at: Date.now(), host })}\n`);
    return { restarting: true };
  },
});

export const remoteStatus = action({
  args: { key: v.string() },
  handler: async (_ctx, args): Promise<RemoteState> => {
    assertDashboardKey(args.key);
    return await remoteState(perryPort());
  },
});

/** "Reach Perry from anywhere": Tailscale serving Perry at https://<this computer>.<tailnet>.ts.net, or not. */
export const setRemote = action({
  args: { key: v.string(), on: v.boolean() },
  handler: async (_ctx, args): Promise<RemoteResult | RemoteOff> => {
    assertDashboardKey(args.key);
    return args.on ? await remoteOn({ port: perryPort(), host: process.env.PERRY_HOST?.trim() || "127.0.0.1" }) : await remoteOff();
  },
});
