import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { v } from "convex/values";
import { HOME, perryFile } from "../runner/home";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalMutation, mutation, query, type ActionCtx, type QueryCtx } from "./_generated/server";
import { forgetDevice, takePairingCode } from "./devices";
import { assertDashboardKey } from "./lib/auth";
import { petActiveAt, petRunning } from "./lib/petLiveness";
import { hashOf, listensOnNetwork, newCode, newKey, PAIRING_MISSES, PAIRING_MS, perryPort, PET_KEY_PREFIX, reachableAddresses } from "./lib/devices";
import { readIdentity } from "./persona";
import { presenceOf } from "./todos";
import { sync } from "./lib/sync";
import { backend } from "../server/live";
import { ArgumentError } from "../server/validate";

/**
 * The desktop pet, turned on and off from the dashboard (Settings → Perry): `perry pet` and `perry pet off`, run by this server on the computer it
 * runs on, as they would be in a terminal there. What each is doing is kept
 * in petSetup, a step at a time, for the page to show; whether he is on
 * screen is his own check-ins (petPresence, todos.presence).
 *
 * His look is his own config file, pet.json in Perry's folder, which his
 * window keeps where he stands and watches for a theme: light, dark, or the
 * system's (the default). The dashboard's theme is each browser's own, so his
 * is set here, and he changes as soon as it is saved, running or not.
 *
 * He can be on the owner's other computers too. Settings makes a pairing
 * code; the pet installed there (pet/connect.js) trades it for a key of its
 * own, which opens only what his page does (server/devices.ts), and is
 * listed there with when it was last heard from, to remove, which takes the
 * key away.
 */

/** A setup this old that never said how it ended is taken to have died with the server. */
const STALE_MS = 20 * 60_000;
/** A page he asked to open that nobody took in this long is let go, so a tab opened later does not jump to it. */
const OPEN_FRESH_MS = 5_000;

export const PET_THEMES = ["system", "light", "dark"] as const;
export type PetTheme = (typeof PET_THEMES)[number];

/** His config file, shared with his window (pet/main.js), which keeps where he stands in it. */
const CONFIG = join(HOME, "pet.json");

function readConfig(): Record<string, unknown> {
  try {
    const config = JSON.parse(readFileSync(CONFIG, "utf8"));
    return config && typeof config === "object" ? config : {};
  } catch {
    return {};
  }
}

/** How soon he stands still when nothing happens, and how often he checks in: performance, balanced (the default) or battery-saver. pet.json's `power`; pet/power.js reads it. */
export const PET_POWER = ["performance", "balanced", "battery-saver"] as const;
export type PetPower = (typeof PET_POWER)[number];
const powerOf = (config: Record<string, unknown>): PetPower =>
  PET_POWER.includes(config.power as PetPower) ? config.power as PetPower : "balanced";

const themeOf = (config: Record<string, unknown>): PetTheme =>
  PET_THEMES.includes(config.theme as PetTheme) ? config.theme as PetTheme : "system";

/** The check-ins of the pet on Perry's own computer, the one turned on and off here; the others have a device. */
const homePet = async (ctx: QueryCtx) => (await ctx.db.query("petPresence").collect()).find((row) => !row.device) ?? null;

/** No microphone identifiers leave the pet window. Paired pets keep their own voice choices. */
export const character = query({
  args: { key: v.string() },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    return {
      name: (await readIdentity(ctx)).name,
      outfits: install?.petOutfits !== false, reactions: install?.petReactions !== false,
      quietHours: install?.quietHours, sounds: install?.petSounds, sendsAtOnce: install?.petSend,
    };
  },
});

export const setCharacter = mutation({
  args: {
    key: v.string(), setting: v.union(v.literal("outfits"), v.literal("reactions"), v.literal("sounds"), v.literal("sendsAtOnce")),
    enabled: v.boolean(),
    /** The home pet imports its old opt-outs only if the dashboard has never saved that choice. */
    ifUnset: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const install = await ctx.db.query("installation").first();
    if (!install) throw new Error("Run pnpm run setup first.");
    const fields = { outfits: "petOutfits", reactions: "petReactions", sounds: "petSounds", sendsAtOnce: "petSend" } as const;
    const field = fields[args.setting];
    if (!args.ifUnset || install[field] === undefined) await ctx.db.patch(install._id, { [field]: args.enabled });
    return null;
  },
});

export const PET_CORNERS = ["bottom-right", "bottom-left", "top-right", "top-left"] as const;
export type PetCorner = (typeof PET_CORNERS)[number];
const cornerOf = (config: Record<string, unknown>): PetCorner | "custom" =>
  Number.isFinite(config.x) && Number.isFinite(config.y) ? "custom"
    : PET_CORNERS.includes(config.corner as PetCorner) ? config.corner as PetCorner : "bottom-right";

export type PetView = {
  running: boolean;
  theme: PetTheme;
  power: PetPower;
  corner: PetCorner | "custom";
  /** The computer Perry runs on, where he appears. */
  host: string;
  /** Whether the owner has ever talked to him. */
  heardVoice: boolean;
  /** What the desktop app on Perry's computer is allowed by the system (microphone, accessibility, screen, notifications, login, wake), once it has said. */
  permissions?: Record<string, boolean>;
  setup: { action: "on" | "off"; state: "working" | "failed" | "done"; step?: string; error?: string; at: number } | null;
};

export const status = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<PetView> => {
    assertDashboardKey(args.key);
    const presence = await homePet(ctx);
    const setup = await ctx.db.query("petSetup").first();
    const config = readConfig();
    const stale = setup?.state === "working" && Date.now() - setup.startedAt > STALE_MS;
    return {
      running: Boolean(presence && petRunning(presence, Date.now())),
      theme: themeOf(config),
      power: powerOf(config),
      corner: cornerOf(config),
      host: hostname(),
      heardVoice: Boolean(await ctx.db.query("petFirstWords").first()),
      ...(presence?.permissions ? { permissions: presence.permissions } : {}),
      setup: setup ? {
        action: setup.action,
        state: stale ? "failed" : setup.state,
        step: setup.step,
        error: stale ? "It stopped without saying why; try again." : setup.error,
        at: setup.finishedAt ?? setup.startedAt,
      } : null,
    };
  },
});

/**
 * The desktop app on a computer says what the system lets it do (its onboarding's Permissions, pet/desktop/permissions.js),
 * apart from the pet's check-in, which would clear it. `device` is set by the server for a paired computer (server/devices.ts).
 * A computer with no check-in yet gets a row that counts as not running (seenAt 0) until its first one.
 */
export const permissions = mutation({
  args: { key: v.string(), device: v.optional(v.id("petDevices")), permissions: v.record(v.string(), v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    // Small and named: the app's rows, never free text.
    const kept = Object.fromEntries(Object.entries(args.permissions).filter(([name]) => /^[a-z]{2,16}$/.test(name)).slice(0, 12));
    const existing = (await ctx.db.query("petPresence").collect()).find((row) => row.device === args.device);
    if (existing) await ctx.db.patch(existing._id, { permissions: kept });
    else await ctx.db.insert("petPresence", { device: args.device, seenAt: 0, activeAt: 0, permissions: kept });
    return null;
  },
});

export const begin = internalMutation({
  args: { action: v.union(v.literal("on"), v.literal("off")) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const setup = await ctx.db.query("petSetup").first();
    // One at a time: a second click while the first is still going joins it.
    if (setup?.state === "working" && Date.now() - setup.startedAt < STALE_MS) return false;
    const row = { action: args.action, state: "working" as const, step: undefined, error: undefined, startedAt: Date.now(), finishedAt: undefined };
    if (setup) await ctx.db.patch(setup._id, row);
    else await ctx.db.insert("petSetup", row);
    return true;
  },
});

export const step = internalMutation({
  args: { text: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const setup = await ctx.db.query("petSetup").first();
    if (setup) await ctx.db.patch(setup._id, { step: args.text.slice(0, 200) });
    return null;
  },
});

export const finish = internalMutation({
  args: { error: v.optional(v.string()), gone: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const setup = await ctx.db.query("petSetup").first();
    if (setup) await ctx.db.patch(setup._id, { state: args.error ? "failed" : "done", error: args.error?.slice(0, 1000), finishedAt: Date.now() });
    // Told to quit, he is gone now, not when his last check-in grows old.
    if (args.gone && !args.error) {
      const presence = await homePet(ctx);
      if (presence) await ctx.db.delete(presence._id);
    }
    return null;
  },
});

/**
 * `perry pet` (or `perry pet off`) on this computer. Its output is read as it
 * comes: a `::step` line is the step it is on; the rest is kept, and its end
 * is what the page shows if it fails.
 */
function perryPet(args: string[], onStep: (text: string) => void): Promise<{ code: number | null; output: string }> {
  // The dashboard's server runs in Perry's folder (perry run starts it there), and `perry run` says what runs his scripts.
  const repo = process.cwd();
  return new Promise((resolve) => {
    const child = spawn(/*turbopackIgnore: true*/ process.env.PERRY_BUN || "bun", [perryFile("scripts", "perry", repo), "pet", ...args], {
      cwd: repo,
      env: { ...process.env, PERRY_PROGRESS: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let partial = "";
    child.stdout.on("data", (chunk: Buffer) => {
      const text = partial + chunk.toString("utf8");
      const lines = text.split(/\r?\n/);
      partial = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("::step ")) onStep(line.slice(7));
        else output += `${line}\n`;
      }
    });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); });
    child.on("error", (error) => resolve({ code: null, output: `Could not start the desktop pet: ${error.message}` }));
    child.on("close", (code) => resolve({ code, output: output + partial }));
  });
}

/** What went wrong, as the command said it: its last lines, without the terminal's colours. */
const ending = (output: string) => output.replace(/\x1b\[[0-9;]*m/g, "").trim().split(/\r?\n/).filter((line) => line.trim()).slice(-6).join("\n");

async function run(ctx: ActionCtx, which: "on" | "off"): Promise<null> {
  if (!(await ctx.runMutation(internal.pet.begin, { action: which }))) return null;
  const result = await perryPet(which === "on" ? [] : ["off"], (text) => void ctx.runMutation(internal.pet.step, { text }).catch(() => {}));
  await ctx.runMutation(internal.pet.finish, {
    ...(result.code === 0 ? {} : { error: ending(result.output) || `The desktop pet ${which === "off" ? "didn't stop" : "stopped"} (${result.code ?? "did not start"}).` }),
    ...(which === "off" ? { gone: true } : {}),
  });
  return null;
}

/** His theme, written to his config file; his window sees it change. */
/** The owner talked to him for the first time. */
export const heardVoice = mutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    if (!await ctx.db.query("petFirstWords").first()) await ctx.db.insert("petFirstWords", { at: Date.now() });
    return null;
  },
});

export const setTheme = action({
  args: { key: v.string(), theme: v.union(v.literal("system"), v.literal("light"), v.literal("dark")) },
  returns: v.null(),
  handler: async (_ctx, args) => {
    assertDashboardKey(args.key);
    writeFileSync(CONFIG, `${JSON.stringify({ ...readConfig(), theme: args.theme }, null, 2)}\n`);
    return null;
  },
});

/** A deliberate move replaces a saved drag position. The next drag wins again. */
export const setCorner = action({
  args: { key: v.string(), corner: v.union(v.literal("bottom-right"), v.literal("bottom-left"), v.literal("top-right"), v.literal("top-left")) },
  returns: v.null(),
  handler: async (_ctx, args) => {
    assertDashboardKey(args.key);
    writeFileSync(CONFIG, `${JSON.stringify({ ...readConfig(), corner: args.corner, x: undefined, y: undefined }, null, 2)}\n`);
    return null;
  },
});

/** His power profile, written to his config file; his window sees it change. */
export const setPower = action({
  args: { key: v.string(), power: v.union(v.literal("performance"), v.literal("balanced"), v.literal("battery-saver")) },
  returns: v.null(),
  handler: async (_ctx, args) => {
    assertDashboardKey(args.key);
    writeFileSync(CONFIG, `${JSON.stringify({ ...readConfig(), power: args.power }, null, 2)}\n`);
    return null;
  },
});

/** Turn the pet on: installed the first time, started, and started at login from now on. */
export const turnOn = action({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    return await run(ctx, "on");
  },
});

/** Turn him off, and stop him starting at login. */
export const turnOff = action({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    return await run(ctx, "off");
  },
});

/**
 * A page of the dashboard, opened from the pet in a tab already open when
 * there is one. The pet asks here; every unlocked dashboard tab watches the
 * latest ask (components/dashboard/shell.tsx), and the first to claim it goes
 * there. The pet claims it too, a moment later: if it wins, no dashboard was
 * open, and it opens a new tab as before.
 */
export const askToOpen = mutation({
  args: { key: v.string(), path: v.string(), ifWatching: v.optional(v.boolean()) },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    // A caller that understands null can open immediately. Leave no pending request
    // for that new tab and supersede any earlier unclaimed click.
    const existing = await ctx.db.query("petOpen").first();
    const runtime = backend();
    if (args.ifWatching && !runtime.dashboardStreams && Date.now() >= runtime.dashboardReconnectUntil) {
      if (existing && existing.claimedAt === undefined) await ctx.db.patch(existing._id, { claimedAt: Date.now() });
      return null;
    }
    // A page of this app, never a link elsewhere (`//host`, `/\host`) or a script.
    const path = /^\/(?![/\\])/.test(args.path) ? args.path.slice(0, 2000) : "/";
    const row = { request: crypto.randomUUID(), path, at: Date.now(), claimedAt: undefined };
    if (existing) await ctx.db.patch(existing._id, row);
    else await ctx.db.insert("petOpen", row);
    return row.request;
  },
});

/** The latest ask, for the dashboard's tabs to watch: the owner's own, never a phone's or another computer's dashboard view (`device`). */
export const openRequest = query({
  args: { key: v.string(), device: v.optional(v.id("petDevices")) },
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    if (args.device) return null;
    const row = await ctx.db.query("petOpen").first();
    return row ? { request: row.request, path: row.path, claimed: row.claimedAt !== undefined } : null;
  },
});

/** Take the ask: true for the first to claim it while it is fresh, false for everyone after. */
export const claimOpen = mutation({
  args: { key: v.string(), request: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const row = await ctx.db.query("petOpen").first();
    if (!row || row.request !== args.request || row.claimedAt !== undefined || Date.now() - row.at > OPEN_FRESH_MS) return false;
    await ctx.db.patch(row._id, { claimedAt: Date.now() });
    return true;
  },
});

// --- On the owner's other computers ------------------------------------------

export type PetDeviceView = {
  /** None for the pet on Perry's own computer. */
  id: Id<"petDevices"> | null;
  name: string;
  platform?: string;
  pairedAt?: number;
  /** When it last checked in, and whether that is recent enough for it to be running. */
  seenAt?: number;
  running: boolean;
  /** Of those running, the one the owner touched last: where the screen is looked at. */
  current: boolean;
  /** The pet of another synced computer itself (Settings → Devices): it has no key to take away. */
  synced?: boolean;
};

export type PetDevicesView = {
  /** Perry's own computer first, then each other computer paired, newest first. */
  devices: PetDeviceView[];
  /** A pairing code still open: when it stops working. The code itself is shown once, as it is made. */
  pairing: { expiresAt: number } | null;
  /** Where another computer may reach this server: Tailscale first, then the local network. */
  addresses: Array<{ address: string; tailscale: boolean }>;
  port: number;
  /** The server listens on this computer alone (PERRY_HOST unset or loopback): no other one can reach it. */
  loopbackOnly: boolean;
  /** Whether the owner is at any of them (todos.presenceOf): away only when every pet running has seen them gone. */
  presence: "here" | "away" | "unknown";
};

/** The pets on each computer, for Settings → Perry. */
export const devices = query({
  args: { key: v.string() },
  handler: async (ctx, args): Promise<PetDevicesView> => {
    assertDashboardKey(args.key);
    const now = Date.now();
    const presence = await ctx.db.query("petPresence").collect();
    const [current] = presence.filter((row) => petRunning(row, now)).sort((a, b) => petActiveAt(b, now) - petActiveAt(a, now) || b.seenAt - a.seenAt);
    const seen = (id: Id<"petDevices"> | null) => {
      const row = presence.find((pet) => (pet.device ?? null) === id);
      return { seenAt: row?.seenAt, running: Boolean(row && petRunning(row, now)), current: Boolean(current && (current.device ?? null) === id) };
    };
    // Phones and desktop apps are listed in Settings → Devices (devices.ts); here, the pets.
    const paired = (await ctx.db.query("petDevices").order("desc").collect()).filter((device) => (device.kind ?? "pet") === "pet");
    const pairing = await ctx.db.query("petPairing").first();
    const loopbackOnly = !listensOnNetwork();
    // Synced, this computer's own pet is a pet device of its own (server/devices.ts), and each other synced
    // computer's own pet is listed as that computer's, not as one paired with a key.
    const local = sync()?.localPet() ?? null;
    return {
      devices: [
        { id: null, name: hostname(), ...seen(local as Id<"petDevices"> | null) },
        ...paired.filter((device) => device._id !== local).map((device) => ({ id: device._id, name: device.name, platform: device.platform, pairedAt: device.pairedAt, ...(device.host && sync() ? { synced: true } : {}), ...seen(device._id) })),
      ],
      pairing: pairing && pairing.expiresAt > now && pairing.misses < PAIRING_MISSES ? { expiresAt: pairing.expiresAt } : null,
      addresses: loopbackOnly ? [] : reachableAddresses(),
      port: perryPort(),
      loopbackOnly,
      presence: await presenceOf(ctx, now),
    };
  },
});

/** A new pairing code, in place of any still open; shown once, as XXXX-XXXX. */
export const pair = mutation({
  args: { key: v.string() },
  returns: v.object({ code: v.string(), expiresAt: v.number() }),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const code = newCode();
    const row = { codeHash: await hashOf(code), expiresAt: Date.now() + PAIRING_MS, misses: 0 };
    const existing = await ctx.db.query("petPairing").first();
    if (existing) await ctx.db.replace(existing._id, row);
    else await ctx.db.insert("petPairing", row);
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt: row.expiresAt };
  },
});

/** The code shown, taken back before anyone uses it. */
export const cancelPairing = mutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const existing = await ctx.db.query("petPairing").first();
    if (existing) await ctx.db.delete(existing._id);
    return null;
  },
});

/**
 * A pet on another computer pairing (pet/connect.js), with the code from
 * Settings and nothing else: no dashboard key. The code works once, for a few
 * minutes, and is traded for a key of the pet's own, given here once and kept
 * only as a hash. A wrong code counts against the open one, which closes after
 * a few. What went wrong is returned rather than thrown, so that the count is kept.
 */
export const redeem = mutation({
  args: { code: v.string(), name: v.string(), platform: v.optional(v.string()) },
  returns: v.union(v.object({ key: v.string(), device: v.id("petDevices"), name: v.string() }), v.object({ error: v.string() })),
  handler: async (ctx, args) => {
    if (await takePairingCode(ctx, args.code, "pet") !== true) {
      return { error: "That pairing code is wrong, already used, or expired. Make a new one in Perry's Settings → Perry." };
    }
    const key = newKey(PET_KEY_PREFIX);
    const name = args.name.trim().slice(0, 80) || "Another computer";
    const device = await ctx.db.insert("petDevices", { name, kind: "pet", platform: args.platform?.slice(0, 40), keyHash: await hashOf(key), pairedAt: Date.now() });
    return { key, device, name };
  },
});

/** A computer removed: its key stops working at once, its pet is no longer counted, and Perry stops waiting on it for a look. */
export const removeDevice = mutation({
  args: { key: v.string(), id: v.id("petDevices") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertDashboardKey(args.key);
    const device = await ctx.db.get(args.id);
    if (!device) return null;
    // Once this computer no longer syncs, another computer's pet is an ordinary leftover, removed like any other.
    if (device.host && sync()) throw new ArgumentError("That is the pet of a computer you sync with. Remove that computer in Settings → Devices instead.");
    await forgetDevice(ctx, args.id, "That computer was removed from Perry.");
    return null;
  },
});
