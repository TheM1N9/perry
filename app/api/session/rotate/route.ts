import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { DEVICE_REFUSAL } from "@/lib/session-key";
import { deviceSessionToken, ownerKey, setSessionCookie } from "@/server/session";
import { envFile, perryFile } from "@/runner/home";

/**
 * Settings → Dashboard key → Rotate key: a new DASHBOARD_KEY in .env.local
 * (where `perry setup` keeps it, and where `perry open`, the CLI and the pet on
 * this computer read it), in force at once. Every other browser session ends;
 * this one gets a new cookie. Runners use their own tokens and pets on other
 * computers their own keys, so neither notices. The pet on this computer is
 * told to load its page again with the new key (`perry pet reload`).
 */
let rotating = false;
const LINE = /^[ \t]*(?:export[ \t]+)?DASHBOARD_KEY[ \t]*=.*$/gm;

export async function POST(request: Request) {
  const headers = new Headers({ "cache-control": "no-store" });
  if (!ownerKey(request)) {
    // A paired phone's or desktop app's dashboard view: never the owner's to rotate (E70).
    if (deviceSessionToken(request)) return Response.json({ error: DEVICE_REFUSAL }, { status: 403, headers });
    return Response.json({ error: "Unlock the dashboard first: wrong or missing dashboard key." }, { status: 401, headers });
  }
  if (rotating) return Response.json({ error: "The key is already being changed." }, { status: 409, headers });
  rotating = true;
  try {
    // The dashboard's server runs from Perry's root: a checkout, or the prebuilt artifact.
    const repo = process.cwd();
    const file = envFile();
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    // A key that comes from elsewhere (the environment that starts Perry) would win again at the next start.
    if (parseEnv(text).DASHBOARD_KEY !== process.env.DASHBOARD_KEY || (text.match(LINE)?.length ?? 0) !== 1) {
      return Response.json({ error: "DASHBOARD_KEY is set outside Perry's settings file (in the environment that starts Perry), so it can't be changed from here. Change it there and restart Perry." }, { status: 409, headers });
    }
    const key = randomBytes(24).toString("base64url");
    const next = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(next, text.replace(LINE, `DASHBOARD_KEY=${key}`), { mode: 0o600, flag: "wx", flush: true });
      renameSync(next, file);
    } finally { rmSync(next, { force: true }); }
    process.env.DASHBOARD_KEY = key;
    setSessionCookie(request, headers);
    // The pet on this computer opened with the old key; this has it load its page with the new one (nothing if it isn't installed).
    try {
      const child = spawn(/*turbopackIgnore: true*/ process.env.PERRY_BUN || "bun", [perryFile("scripts", "perry", repo), "pet", "reload"], { cwd: repo, env: process.env, detached: true, stdio: "ignore", windowsHide: true });
      child.on("error", () => console.warn("[perry] could not tell the desktop pet about the new dashboard key; restart it with: perry pet"));
      child.unref();
    } catch { console.warn("[perry] could not tell the desktop pet about the new dashboard key; restart it with: perry pet"); }
    return Response.json({ rotated: true }, { headers });
  } finally { rotating = false; }
}
