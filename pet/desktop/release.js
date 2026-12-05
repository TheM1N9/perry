/**
 * The Perry the desktop app carries: Perry prebuilt (scripts/build-artifact.ts), the dashboard, its server and the
 * runner, which pet/installer/build.mjs puts in the app's resources as `perry`. Setting Perry up on this computer
 * (setup.js) copies it to where the perry command's releases go (install.sh, install.ps1), so the app and the command
 * share one Perry of one version, in Perry's own folder:
 *
 *   <home>/runtime/versions/<version>/   a release, complete or not there at all
 *   <home>/runtime/current               a link to the release in use (a junction on Windows)
 *
 * The release in use and the one before it are kept; older ones go. Nothing is built or downloaded.
 *
 * A release runs on the Node it carries (the perry command's release, which every app carries too: its npm installs
 * engines, and an engine that is a Node script runs on it, on a computer with no Node; and Linux's AppImage starts
 * Electron with Chromium's --no-sandbox, which Electron run as Node refuses), else on this app's Electron run as Node.
 */

import { existsSync, readFileSync, readlinkSync } from "node:fs";
import { cp, mkdir, readdir, readlink, rename, rm, symlink, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { compareVersions } from "./version.js";

/** What a version may be called: it names a folder. */
const VERSION = /^[A-Za-z0-9._+-]+$/;

export const releasesDir = (home) => join(home, "runtime", "versions");
export const currentDir = (home) => join(home, "runtime", "current");

/** The Perry this packaged app carries, or null (run from a checkout, or an app built without one). */
export function bundledPerry({ packaged, resourcesPath = process.resourcesPath }) {
  const dir = packaged && resourcesPath ? join(resourcesPath, "perry") : null;
  return dir && existsSync(join(dir, "perry-artifact.json")) && existsSync(join(dir, "scripts", "perry.mjs")) ? dir : null;
}

/** A release's version, from its perry-artifact.json, or null when it names none Perry can use. */
export function releaseVersion(dir) {
  try {
    const { version } = JSON.parse(readFileSync(join(dir, "perry-artifact.json"), "utf8"));
    return typeof version === "string" && VERSION.test(version) ? version : null;
  } catch {
    // Missing or unreadable: not a release.
    return null;
  }
}

const complete = (dir) => existsSync(join(dir, "scripts", "perry.mjs")) && releaseVersion(dir) !== null;

/**
 * What runs a release's perry command: { program, env }, env being what it needs besides (Electron run as Node).
 * `execPath` is this app's own program: the AppImage file rather than its mount, which goes when the app quits.
 */
export function releaseProgram(dir, { platform = process.platform, execPath = process.execPath } = {}) {
  const node = platform === "win32" ? join(dir, "node", "node.exe") : join(dir, "node", "bin", "node");
  if (existsSync(node)) return { program: node, env: {} };
  return { program: execPath, env: { ELECTRON_RUN_AS_NODE: "1" } };
}

/** Where `current` links: Windows hands a junction's target over as \\?\C:\… */
const linked = (home, target) => resolve(dirname(currentDir(home)), target.replace(/^\\\\\?\\/, ""));

/** The release `current` links to now, or null. */
export async function releaseInUse(home) {
  try {
    return linked(home, await readlink(currentDir(home)));
  } catch {
    // No link: no release in use.
    return null;
  }
}

/**
 * Whether the Perry this app carries is newer than the release in use: the app updated itself, and setup.js moves
 * Perry onto the one it now carries. Never with no release in use (nothing set up yet), nor over a newer one (the perry
 * command's `perry update` may have gone further), nor between versions that can't be compared.
 */
export function carriedNewer(home, bundle) {
  if (!bundle) return false;
  let inUse;
  try { inUse = linked(home, readlinkSync(currentDir(home))); } catch { return false; }
  return complete(inUse) && compareVersions(releaseVersion(bundle), releaseVersion(inUse)) === 1;
}

/**
 * The carried Perry copied into <home>/runtime/versions/<version>, unless that release is there already (the perry
 * command's, or an earlier setup's). Through <version>.partial, so a folder named for a version is always whole.
 * Resolves { version, target, previous, fresh }, `previous` being the release in use before, if another; null if
 * `signal` ended it first.
 */
export async function copyRelease({ bundle, home, signal }) {
  const version = releaseVersion(bundle);
  if (!version) throw new Error(`${bundle} names no version`);
  const target = join(releasesDir(home), version);
  const inUse = await releaseInUse(home);
  const previous = inUse && inUse !== target ? inUse : null;
  if (complete(target)) return { version, target, previous, fresh: false };
  await mkdir(releasesDir(home), { recursive: true });
  const partial = `${target}.partial`;
  await rm(partial, { recursive: true, force: true });
  await cp(bundle, partial, { recursive: true, verbatimSymlinks: true });
  if (signal?.aborted) {
    await rm(partial, { recursive: true, force: true });
    return null;
  }
  await rm(target, { recursive: true, force: true });
  await rename(partial, target);
  return { version, target, previous, fresh: true };
}

/**
 * `current` pointed at `target`, and the releases other than it and `previous` removed. The release in use chosen
 * again (a setup run again) changes nothing, so the one kept from before it stays.
 */
export async function useRelease({ home, target, previous, platform = process.platform }) {
  const current = currentDir(home);
  if (await releaseInUse(home) === target) return;
  if (platform === "win32") {
    // A junction needs no administrator; it is replaced, never renamed over.
    await unlink(current).catch((error) => { if (error?.code !== "ENOENT") throw error; });
    await symlink(target, current, "junction");
  } else {
    // Renamed over the old link, so `current` always names a release.
    const next = `${current}.next`;
    await rm(next, { force: true });
    await symlink(target, next);
    await rename(next, current);
  }
  for (const name of await readdir(releasesDir(home))) {
    const dir = join(releasesDir(home), name);
    if (dir !== target && dir !== previous) await rm(dir, { recursive: true, force: true }).catch(() => { /* in use (Windows): next time */ });
  }
}
