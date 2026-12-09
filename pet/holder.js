/**
 * One Perry app per computer (per PERRY_HOME). Electron's single-instance lock
 * keeps a second copy from running and tells the one running what it was
 * asked; this file is how others can tell who holds it, without asking it:
 *
 *   holder     the process running now: its pid, whether it is the installed
 *              app (Perry.app, the Windows or Linux install) or Electron run
 *              from Perry's checkout (`perry pet`, `perry desktop`), and
 *              whether its desktop app is on. Cleared as it quits.
 *   installed  the installed app's own program, written each time it runs,
 *              so `perry start` starts it rather than a second Electron.
 *
 * Both are kept in desktop.json (desktop/server.js). Plain JavaScript and no
 * Electron, as scripts/pet.ts reads it from the `perry` command.
 */

import { existsSync } from "node:fs";
import { desktopState } from "./desktop/server.js";

/** Signal 0 only asks whether it is there; EPERM is a process that is, owned by someone else. */
function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** The Perry app running now, or null: { pid, packaged, desktop }. */
export function holderOf(home) {
  const holder = desktopState(home).read().holder;
  return holder && typeof holder === "object" && alive(holder.pid) ? holder : null;
}

/** The installed app's program and the arguments it starts with, if it is still there: { program, args, bundle? }. */
export function installedApp(home) {
  const app = desktopState(home).read().installed;
  if (!app || typeof app.program !== "string" || !existsSync(app.program)) return null;
  return { program: app.program, args: Array.isArray(app.args) ? app.args.filter((arg) => typeof arg === "string") : [], ...(typeof app.bundle === "string" ? { bundle: app.bundle } : {}) };
}

/** This process holds the lock: says so, with what it is (merged with what it said before). */
export function recordHolder(home, patch) {
  const file = desktopState(home);
  const before = file.read().holder;
  file.save({ holder: { ...(before?.pid === process.pid ? before : {}), pid: process.pid, ...patch } });
}

/** Quitting: no longer the one running, unless another already said it is. */
export function clearHolder(home) {
  const file = desktopState(home);
  if (file.read().holder?.pid === process.pid) file.save({ holder: undefined });
}

/** The installed app, running: where it is, for `perry start` to start it next time. */
export function recordInstalled(home, app) {
  desktopState(home).save({ installed: app });
}
