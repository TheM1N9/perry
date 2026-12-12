import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

/** A Chromium-family browser's data folder, per platform. Keychain names are macOS-only. */
export type SourceBrowser = { name: string; root: string; keychain?: { service: string; account: string }; process?: string };
const profileName = /^(Default|Profile \d+)$/;
export const cookieFile = join("Network", "Cookies");

function mac(name: string, folder: string, app: string, process = app): SourceBrowser {
  return { name, root: join(homedir(), "Library", "Application Support", folder), keychain: { service: `${app} Safe Storage`, account: app }, process };
}
export function sourceBrowsers(): SourceBrowser[] {
  // A disposable root for end-to-end runs. Never dashboard input.
  if (process.env.PERRY_IMPORT_CHROME_ROOT) return [{ name: "Google Chrome", root: process.env.PERRY_IMPORT_CHROME_ROOT, keychain: { service: "Chrome Safe Storage", account: "Chrome" }, process: "Google Chrome" }];
  if (process.platform === "darwin") return [
    mac("Google Chrome", join("Google", "Chrome"), "Chrome", "Google Chrome"),
    mac("Arc", join("Arc", "User Data"), "Arc"),
    mac("Microsoft Edge", "Microsoft Edge", "Microsoft Edge"),
    mac("Brave", join("BraveSoftware", "Brave-Browser"), "Brave", "Brave Browser"),
    mac("Chromium", "Chromium", "Chromium"),
  ];
  if (process.platform === "win32") {
    // Windows import is verified against Chrome's protected storage only.
    const local = process.env.LOCALAPPDATA; return local ? [{ name: "Google Chrome", root: join(local, "Google", "Chrome", "User Data") }] : [];
  }
  const config = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return [
    { name: "Google Chrome", root: join(config, "google-chrome") },
    { name: "Microsoft Edge", root: join(config, "microsoft-edge") },
    { name: "Brave", root: join(config, "BraveSoftware", "Brave-Browser") },
    { name: "Chromium", root: join(config, "chromium") },
    { name: "Chromium", root: join(homedir(), "snap", "chromium", "common", "chromium") },
  ];
}
/** Which data Perry can copy on this computer. Everything else is shown, with the reason. */
export function importCapabilities(): { platform: "mac" | "windows" | "linux"; copies: { cookies: boolean; passwords: boolean; history: boolean; extensions: boolean } } {
  if (process.platform === "win32") return { platform: "windows", copies: { cookies: true, passwords: true, history: true, extensions: true } };
  if (process.platform === "darwin") return { platform: "mac", copies: { cookies: true, passwords: false, history: true, extensions: true } };
  return { platform: "linux", copies: { cookies: false, passwords: false, history: false, extensions: false } };
}

const infoCache = z.object({ profile: z.object({ info_cache: z.record(z.string(), z.object({ name: z.string().optional(), user_name: z.string().optional() }).passthrough()) }) });
export type SourceProfile = { browser: SourceBrowser; root: string; name: string; path: string; id: string; label: string; account: string | null };
export class SourceBlocked extends Error {}

/** Reads each browser's Local State. Only a permission error stops the whole list; a missing browser is simply absent. */
export function sourceProfiles(): SourceProfile[] {
  const found: SourceProfile[] = []; let blocked = false;
  for (const browser of sourceBrowsers()) {
    let text: string;
    try { text = readFileSync(join(browser.root, "Local State"), "utf8"); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code === "EPERM" || (cause as NodeJS.ErrnoException).code === "EACCES") blocked = true; continue; }
    let json: unknown; try { json = JSON.parse(text); } catch { continue; }
    const parsed = infoCache.safeParse(json); if (!parsed.success) continue;
    for (const [name, info] of Object.entries(parsed.data.profile.info_cache)) {
      if (!profileName.test(name) || !existsSync(join(browser.root, name))) continue;
      found.push({ browser, root: browser.root, name, path: join(browser.root, name), id: createHash("sha256").update(`${browser.root}:${name}`).digest("hex"), label: info.name || name, account: info.user_name || null });
    }
  }
  if (!found.length && blocked) throw new SourceBlocked(process.platform === "darwin" ? "macOS is blocking Perry from reading your browsers' data. Open System Settings → Privacy & Security → Full Disk Access, turn on Perry, then reopen this." : "Perry isn't allowed to read your browsers' data.");
  return found;
}

/** Counts rows in a database a running browser may hold open. Immutable and read-only, so it never locks or writes it. */
export function countRows(file: string, sql: string): number | null {
  if (!existsSync(file)) return 0;
  let db: DatabaseSync | undefined;
  try { db = new DatabaseSync(`${pathToFileURL(file).href}?mode=ro&immutable=1`, { readOnly: true }); return Number(db.prepare(sql).get()?.n ?? 0); }
  catch { return null; }
  finally { db?.close(); }
}
