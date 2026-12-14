import { execFile } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { HOME } from "../runner/home";
import { sourceBrowsers } from "./browser-import-sources";

/**
 * macOS gives Full Disk Access to Perry.app, but the service runs under launchd as bun, so it gets EPERM on
 * the browsers' folders. Perry.app, started through LaunchServices with --perry-copy-browser-data
 * (pet/browser-copy.js), copies the files into a private folder here. Never ask for access for bun or node.
 */
const exec = promisify(execFile);
export const installApp = "Install or open Perry.app, then turn on Full Disk Access for it in System Settings → Privacy & Security.";
export const appDenied = "Full Disk Access for Perry.app is off. Turn it on in System Settings → Privacy & Security → Full Disk Access, then retry.";
const BUNDLE_ID = "app.perry.desktop";

export const denied = (cause: unknown) => ["EPERM", "EACCES"].includes((cause as NodeJS.ErrnoException)?.code ?? "");
/** Fixture runs can route every read through the app copy, to drive it without macOS privacy settings. */
export const fixtureCopy = () => process.env.PERRY_IMPORT_FORCE_COPY === "1" && sourceBrowsers().some(browser => browser.fixture);

async function bundleId(app: string) {
  try { return (await exec("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", join(app, "Contents", "Info.plist")], { timeout: 5000 })).stdout.trim(); }
  catch { return ""; }
}
/** The installed Perry.app, by bundle id. A fixture run uses only the app it names, never the owner's. */
export async function desktopApp(): Promise<string | null> {
  if (sourceBrowsers().some(browser => browser.fixture)) return process.env.PERRY_DESKTOP_APP && existsSync(process.env.PERRY_DESKTOP_APP) ? process.env.PERRY_DESKTOP_APP : null;
  let found: string[] = [];
  try { found = (await exec("/usr/bin/mdfind", [`kMDItemCFBundleIdentifier == '${BUNDLE_ID}'`], { timeout: 10_000 })).stdout.split("\n").filter(path => path.endsWith(".app")); }
  catch { /* Spotlight off or slow: look in the usual places */ }
  // The usual places first; never a copy in the Trash or on a mounted installer disk.
  for (const app of ["/Applications/Perry.app", join(homedir(), "Applications", "Perry.app"), ...found.filter(path => !path.includes("/.Trash/") && !path.startsWith("/Volumes/"))]) {
    if (existsSync(app) && await bundleId(app) === BUNDLE_ID) return app;
  }
  return null;
}

/**
 * Requests this service has in flight, by one-time nonce: the manifest's digest. Perry.app copies nothing until
 * the service confirms one (routes/copy-check.ts), so another program can't borrow its Full Disk Access.
 * Kept on globalThis: the route and the import may load separate copies of this module. Entries live only
 * while their `open` runs.
 */
const requests = ((globalThis as { __perryCopyRequests?: Map<string, string> }).__perryCopyRequests ??= new Map<string, string>());
export function confirmCopy(nonce: string, digest: string) {
  const expected = requests.get(nonce);
  if (!expected) return false;
  requests.delete(nonce);
  return timingSafeEqual(Buffer.from(expected), Buffer.from(digest));
}

export type CopyItem = { source: string; target: string; kind: "file" | "dir" | "manifests" };
const resultSchema = z.object({ version: z.literal(1), error: z.string().optional(), items: z.array(z.object({ ok: z.boolean(), code: z.string().optional(), size: z.number().optional(), mtimeMs: z.number().optional() })).optional() });
export type CopyResult = { ok: boolean; code?: string; size?: number; mtimeMs?: number };

/**
 * Copy `items` through Perry.app into a fresh private folder. The caller reads from `dir` and calls `done()`.
 * Missing files come back as ENOENT; a denial for Perry.app itself throws.
 */
export async function copyThroughApp(items: CopyItem[]): Promise<{ dir: string; results: CopyResult[]; done(): void }> {
  const app = await desktopApp();
  if (!app) throw new Error(installApp);
  const base = join(HOME, "browser");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const real = realpathSync(base);
  // A copy left by a crash or timeout holds browser databases: clear any older than an hour.
  for (const name of readdirSync(real)) {
    if (!/^import-(copy|request)-/.test(name)) continue;
    try { if (Date.now() - lstatSync(join(real, name)).mtimeMs > 3_600_000) rmSync(join(real, name), { recursive: true, force: true }); } catch { /* gone already */ }
  }
  const dir = mkdtempSync(join(real, "import-copy-")), request = mkdtempSync(join(real, "import-request-"));
  chmodSync(dir, 0o700); chmodSync(request, 0o700);
  const done = () => { rmSync(dir, { recursive: true, force: true }); };
  const cleanup: Array<() => void> = [];
  try {
    const manifest = join(request, "manifest.json"), nonce = randomBytes(32).toString("hex");
    const text = JSON.stringify({ version: 1, nonce, destination: dir, items });
    writeFileSync(manifest, text, { mode: 0o600, flag: "wx" });
    requests.set(nonce, createHash("sha256").update(text).digest("hex"));
    cleanup.push(() => requests.delete(nonce));
    const env = process.env.PERRY_HOME ? ["--env", `PERRY_HOME=${process.env.PERRY_HOME}`] : [];
    const fixtures = sourceBrowsers().some(browser => browser.fixture)
      ? (["PERRY_IMPORT_CHROME_ROOT", "PERRY_IMPORT_BRAVE_ROOT", "PERRY_URL", "DASHBOARD_KEY"] as const).flatMap(name => process.env[name] !== undefined ? ["--env", `${name}=${process.env[name]}`] : [])
      : [];
    try { await exec("/usr/bin/open", ["-n", "-g", "-W", ...env, ...fixtures, "-a", app, "--args", "--perry-copy-browser-data", manifest], { timeout: 120_000 }); }
    catch { throw new Error("Perry.app couldn't copy your browser data. Update Perry.app, open it once, then retry."); }
    let parsed: z.infer<typeof resultSchema>;
    try { parsed = resultSchema.parse(JSON.parse(readFileSync(join(request, "result.json"), "utf8"))); }
    catch { throw new Error("Perry.app didn't copy your browser data. Update Perry.app, open it once, then retry."); }
    if (parsed.error === "unconfirmed") throw new Error("Perry.app couldn't reach Perry to confirm the copy. Check that Perry is running, then retry.");
    if (parsed.error || !parsed.items || parsed.items.length !== items.length) throw new Error("Perry.app refused the copy request. Retry the import.");
    if (parsed.items.some(item => item.code === "EPERM" || item.code === "EACCES")) throw new Error(appDenied);
    return { dir, results: parsed.items, done };
  } catch (error) { done(); throw error; }
  finally { cleanup.forEach(run => run()); rmSync(request, { recursive: true, force: true }); }
}
