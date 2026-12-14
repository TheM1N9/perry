import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

/** A Chromium-family browser's data folder, per platform. Keychain names are macOS-only. */
export type SourceBrowser = { name: string; root: string; keychain?: { service: string; account: string }; process?: string; fixture?: boolean };
const profileName = /^(Default|Profile \d+)$/;
export const cookieFile = join("Network", "Cookies");

function mac(name: string, folder: string, app: string, process = app): SourceBrowser {
  return { name, root: join(homedir(), "Library", "Application Support", folder), keychain: { service: `${app} Safe Storage`, account: app }, process };
}
export function sourceBrowsers(): SourceBrowser[] {
  // Any override disables discovery of ALL personal profiles.
  const chrome = process.env.PERRY_IMPORT_CHROME_ROOT, brave = process.env.PERRY_IMPORT_BRAVE_ROOT;
  if (chrome !== undefined || brave !== undefined) {
    const fixtures: SourceBrowser[] = [];
    if (chrome) fixtures.push({ ...mac("Google Chrome", "", "Chrome", "Google Chrome"), root: chrome, fixture: true });
    if (brave) fixtures.push({ ...mac("Brave", "", "Brave", "Brave Browser"), root: brave, fixture: true });
    return fixtures;
  }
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
export function importCapabilities(): { platform: "mac" | "windows" | "linux"; copies: { bookmarks: boolean; cookies: boolean; passwords: boolean; history: boolean; extensions: boolean } } {
  if (process.platform === "win32") return { platform: "windows", copies: { bookmarks: true, cookies: true, passwords: true, history: true, extensions: true } };
  if (process.platform === "darwin") return { platform: "mac", copies: { bookmarks: true, cookies: true, passwords: true, history: true, extensions: true } };
  return { platform: "linux", copies: { bookmarks: true, cookies: false, passwords: false, history: false, extensions: false } };
}

const infoCache = z.object({ profile: z.object({ info_cache: z.record(z.string(), z.object({ name: z.string().optional(), user_name: z.string().optional() }).passthrough()) }) });
/** `copied`: macOS denied the service, so Perry.app copies this profile's files out (browser-import-copy.ts). */
export type SourceProfile = { browser: SourceBrowser; root: string; name: string; path: string; id: string; label: string; account: string | null; copied?: boolean };

/** The profiles a browser's Local State lists. */
export function profilesIn(browser: SourceBrowser, text: string, copied: boolean): SourceProfile[] {
  let json: unknown; try { json = JSON.parse(text); } catch { return []; }
  const parsed = infoCache.safeParse(json); if (!parsed.success) return [];
  return Object.entries(parsed.data.profile.info_cache).flatMap(([name, info]) => {
    // A copied browser's folders can't be checked from here; its files are copied by name later.
    if (!profileName.test(name) || !copied && !existsSync(join(browser.root, name))) return [];
    return [{ browser, root: browser.root, name, path: join(browser.root, name), id: createHash("sha256").update(`${browser.root}:${name}`).digest("hex"), label: info.name || name, account: info.user_name || null, ...(copied ? { copied } : {}) }];
  });
}

/** Keep readable profiles visible even if another browser denied access. `denied`: the browsers whose folder the OS refused. */
export function sourceProfiles(denyAll = false) {
  const found: SourceProfile[] = [];
  const denied: SourceBrowser[] = [];
  for (const browser of sourceBrowsers()) {
    let text: string;
    try {
      if (denyAll) throw Object.assign(new Error("fixture"), { code: "EPERM" });
      text = readFileSync(join(browser.root, "Local State"), "utf8");
    } catch (cause) { if ((cause as NodeJS.ErrnoException).code === "EPERM" || (cause as NodeJS.ErrnoException).code === "EACCES") denied.push(browser); continue; }
    found.push(...profilesIn(browser, text, false));
  }
  return { found, denied };
}

/** Counts rows in a database a running browser may hold open. Immutable and read-only, so it never locks or writes it. */
export function countRows(file: string, sql: string): number | null {
  if (!existsSync(file)) return 0;
  let db: DatabaseSync | undefined;
  try { db = new DatabaseSync(`${pathToFileURL(file).href}?mode=ro&immutable=1`, { readOnly: true }); return Number(db.prepare(sql).get()?.n ?? 0); }
  catch { return null; }
  finally { db?.close(); }
}
