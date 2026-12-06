import { spawn } from "node:child_process";
import { createHash, verify, X509Certificate } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runs } from "../convex/lib/checkout";
import { channelBase } from "../pet/desktop/version.js";
import { isPrebuilt, PATHS } from "../runner/home";

/**
 * The iPhone app's updates this Perry has to give (app/api/phone-app): its JavaScript and assets, made and signed with
 * each nightly (mobile/README.md, "Updates").
 *
 *   ios/<native build>/manifest.json, signature   the update for that build of the app, and its signature
 *   files/<sha256>                                what it names
 *
 * A release carries the one made from its own commit, in phone-app/. A checkout gets the nightly's, and only one made
 * from a commit it has: an app newer than Perry could ask him for what he can't do yet. Perry has no key. He can pass an
 * update on, not make or change one, and the phone checks it again.
 */
const REPO = process.cwd();
const KEPT = PATHS.phoneApp;
/** Where the one being got is put together; never served. */
const WORK = join(KEPT, ".new");
const COMMIT = /^[0-9a-f]{40}$/;
/** The one served, and the one before it: a phone may be halfway through it. */
const KEEP = 2;

type Manifest = { createdAt: string; runtimeVersion: string; launchAsset: { hash: string }; assets: Array<{ hash: string }>; extra: { perry: { commit: string } } };
type Update = { folder: string; commit: string; builds: Array<{ runtimeVersion: string; createdAt: string }> };

const carries = () => isPrebuilt(REPO) && !existsSync(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ REPO, ".git"));
const list = (folder: string) => readdir(/*turbopackIgnore: true*/ folder).catch(() => [] as string[]);
const build = (folder: string, name: string) => join(/*turbopackIgnore: true*/ folder, "ios", name);

/** What there is to serve, the newest first. */
export async function phoneUpdates(): Promise<Update[]> {
  const folders = carries() ? [join(/*turbopackIgnore: true*/ REPO, "phone-app")] : (await list(KEPT)).filter((name) => COMMIT.test(name)).map((name) => join(/*turbopackIgnore: true*/ KEPT, name));
  const found = await Promise.all(folders.map(async (folder): Promise<Update | null> => {
    // Not whole, or not readable: none.
    const manifests = await Promise.all((await list(join(/*turbopackIgnore: true*/ folder, "ios"))).map(async (name) => JSON.parse(await readFile(/*turbopackIgnore: true*/ join(build(folder, name), "manifest.json"), "utf8")) as Manifest)).catch(() => []);
    return manifests.length ? { folder, commit: manifests[0].extra.perry.commit, builds: manifests.map(({ runtimeVersion, createdAt }) => ({ runtimeVersion, createdAt })) } : null;
  }));
  return found.filter((update) => update !== null).sort((a, b) => b.builds[0].createdAt.localeCompare(a.builds[0].createdAt));
}

/** The manifest for a build of the app, byte for byte as it was signed, and its signature. */
export async function phoneManifest(runtimeVersion: string): Promise<{ body: Buffer; signature: string } | null> {
  const [newest] = await phoneUpdates();
  if (!newest?.builds.some((one) => one.runtimeVersion === runtimeVersion)) return null;
  const folder = build(newest.folder, runtimeVersion);
  const [body, signature] = await Promise.all([readFile(/*turbopackIgnore: true*/ join(folder, "manifest.json")), readFile(/*turbopackIgnore: true*/ join(folder, "signature"), "utf8")]);
  return { body, signature: signature.trim() };
}

/** Where a file an update names is, by its SHA-256; null when no update here has it. */
export async function phoneFile(sha256: string): Promise<string | null> {
  if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
  return (await phoneUpdates()).map(({ folder }) => join(/*turbopackIgnore: true*/ folder, "files", sha256)).find((file) => existsSync(/*turbopackIgnore: true*/ file)) ?? null;
}

// --- Getting the nightly's, for a checkout ------------------------------------------------

/** The nightly whose update wasn't taken, and when: not downloaded again at every look. */
let refused = { commit: "", at: 0 };
const AGAIN_MS = 60 * 60_000;

const clear = () => rm(/*turbopackIgnore: true*/ WORK, { recursive: true, force: true });

/**
 * Lets go of what is not to be served: one newer than this Perry, who went back to an older commit; all but the last
 * two; one that can't be read. Moved away first, so one half deleted is never served.
 */
async function tidy() {
  const whole = await phoneUpdates();
  const newer = new Set<string>();
  for (const { folder, commit } of whole) if (await runs(commit) === false) newer.add(folder);
  const keep = new Set(whole.map(({ folder }) => folder).filter((folder) => !newer.has(folder)).slice(0, KEEP));
  for (const name of await list(KEPT)) {
    const folder = join(/*turbopackIgnore: true*/ KEPT, name);
    if (!COMMIT.test(name) || keep.has(folder)) continue;
    await clear();
    await rename(/*turbopackIgnore: true*/ folder, WORK);
  }
  await clear();
}

/** Looks at the nightly, and gets its update when it is for this Perry. What can't be got now is for the next look. */
export async function lookForPhoneApp(): Promise<void> {
  if (carries()) return;
  await tidy();
  const base = channelBase("nightly", process.env.PERRY_RELEASES?.trim());
  const get = (name: string, ms: number) => fetch(`${base}/${name}`, { signal: AbortSignal.timeout(ms) }).then(async (response) => response.ok ? Buffer.from(await response.arrayBuffer()) : null).catch(() => null);
  const release = await get("release.json", 30_000);
  const commit = release && String((JSON.parse(release.toString("utf8")) as { commit?: unknown }).commit);
  if (!commit || (commit === refused.commit && Date.now() - refused.at < AGAIN_MS)) return;
  // One git doesn't know is newer, or another branch's.
  if (!(await runs(commit)) || existsSync(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ KEPT, commit))) return;
  const archive = await get("phone-app.tar.gz", 5 * 60_000);
  if (!archive) return;
  try {
    await take(archive);
  } catch (error) {
    refused = { commit, at: Date.now() };
    console.warn(`[perry] the phone app's update from ${commit.slice(0, 7)} was not taken: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await clear();
  }
}

/** The update in an archive, kept once every part of it is what was signed, and none of what else the archive holds. */
async function take(archive: Buffer): Promise<void> {
  const [unpacked, whole] = [join(/*turbopackIgnore: true*/ WORK, "unpacked"), join(/*turbopackIgnore: true*/ WORK, "whole")];
  await clear();
  await mkdir(/*turbopackIgnore: true*/ unpacked, { recursive: true });
  await mkdir(/*turbopackIgnore: true*/ join(whole, "files"), { recursive: true });
  await untar(archive, unpacked);
  const from = join(/*turbopackIgnore: true*/ unpacked, "phone-app");
  // The certificate the app is built with, as this checkout has it.
  const { publicKey } = new X509Certificate(await readFile(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ REPO, "mobile", "certs", "phone-updates.crt")));
  const builds = await readdir(/*turbopackIgnore: true*/ join(from, "ios"));
  let commit = "";
  for (const name of builds) {
    const body = await readFile(/*turbopackIgnore: true*/ join(build(from, name), "manifest.json"));
    const signature = await readFile(/*turbopackIgnore: true*/ join(build(from, name), "signature"), "utf8");
    if (!verify("RSA-SHA256", body, publicKey, Buffer.from(/^sig="([^"]+)"/.exec(signature)?.[1] ?? "", "base64"))) throw new Error("it isn't signed with the app's key");
    const manifest = JSON.parse(body.toString("utf8")) as Manifest;
    commit = manifest.extra.perry.commit;
    if (manifest.runtimeVersion !== name) throw new Error("it is for another build of the app than it says");
    if (!(await runs(commit))) throw new Error("it is newer than this Perry");
    for (const { hash } of [manifest.launchAsset, ...manifest.assets]) {
      const sha256 = Buffer.from(hash, "base64url").toString("hex");
      const bytes = await readFile(/*turbopackIgnore: true*/ join(from, "files", sha256));
      if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("a file in it was changed");
      await writeFile(/*turbopackIgnore: true*/ join(whole, "files", sha256), bytes);
    }
    await mkdir(/*turbopackIgnore: true*/ build(whole, name), { recursive: true });
    await writeFile(/*turbopackIgnore: true*/ join(build(whole, name), "manifest.json"), body);
    await writeFile(/*turbopackIgnore: true*/ join(build(whole, name), "signature"), signature);
  }
  if (!commit) throw new Error("there is none in it");
  // Moved in whole: a folder named for a commit is always a complete update.
  const target = join(/*turbopackIgnore: true*/ KEPT, commit);
  if (!existsSync(/*turbopackIgnore: true*/ target)) await rename(/*turbopackIgnore: true*/ whole, target);
}

function untar(archive: Buffer, folder: string): Promise<void> {
  // Windows' own tar: Git's, if earlier on PATH, reads a path there as another computer's.
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  return new Promise((done, failed) => {
    const child = spawn(tar, ["-xzf", "-"], { cwd: folder, stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    child.on("error", failed).on("close", (code) => code === 0 ? done() : failed(new Error("it couldn't be unpacked")));
    // It closes early on a broken archive; its exit code says so.
    child.stdin.on("error", () => {});
    child.stdin.end(archive);
  });
}
