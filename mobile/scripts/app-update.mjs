// The iPhone app's JavaScript and assets as an update for the app already installed, not signed yet (sign-app-update.mjs):
//   node scripts/app-update.mjs <folder>      in mobile/, with PERRY_IOS_PUSH as the app was built with
// It writes <folder>/ios/<native hash>/manifest.json, in Expo's update format (https://docs.expo.dev/technical-specs/expo-updates-1/),
// and the files it names as <folder>/files/<sha256>. Their addresses are relative, so one signature holds for every Perry
// that serves them. Its date is the commit's: a commit built again is never newer than the one after it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const out = process.argv[2] && resolve(process.argv[2]);
if (!out) { console.error("Usage: node scripts/app-update.mjs <folder>"); process.exit(2); }
const run = (command, args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] }).trim();

const [commit, date] = run("git", ["show", "-s", "--format=%H%n%cI", "HEAD"]).split("\n");
const createdAt = new Date(date).toISOString();
// As expo-updates hashes it into the app: ios/ and android/ are generated (expo prebuild), so they say nothing more.
const { createFingerprintAsync } = createRequire(import.meta.url)("expo/fingerprint");
const { hash: runtimeVersion } = await createFingerprintAsync(process.cwd(), { platforms: ["ios"], ignorePaths: ["android/**/*", "ios/**/*"] });
const expoClient = JSON.parse(run("pnpm", ["exec", "expo", "config", "--type", "public", "--json"]).split("\n").at(-1));

const dist = mkdtempSync(join(tmpdir(), "perry-app-update-"));
try {
  run("pnpm", ["exec", "expo", "export", "--platform", "ios", "--output-dir", dist]);
  const { bundle, assets } = JSON.parse(readFileSync(join(dist, "metadata.json"), "utf8")).fileMetadata.ios;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "files"), { recursive: true });
  const add = (path, extension, contentType) => {
    const bytes = readFileSync(join(dist, path));
    const sha256 = createHash("sha256").update(bytes).digest();
    copyFileSync(join(dist, path), join(out, "files", sha256.toString("hex")));
    return { hash: sha256.toString("base64url"), key: createHash("md5").update(bytes).digest("hex"), fileExtension: `.${extension}`, contentType, url: `files/${sha256.toString("hex")}` };
  };
  const launchAsset = add(bundle, "bundle", "application/javascript");
  const others = assets.map(({ path, ext }) => add(path, ext, "application/octet-stream")).sort((a, b) => a.hash < b.hash ? -1 : 1);
  const id = createHash("sha256").update(JSON.stringify([runtimeVersion, commit, createdAt, launchAsset.hash, others.map(({ hash }) => hash)])).digest("hex");
  const manifest = {
    id: `${id.slice(0, 8)}-${id.slice(8, 12)}-4${id.slice(13, 16)}-8${id.slice(17, 20)}-${id.slice(20, 32)}`,
    createdAt, runtimeVersion, launchAsset, assets: others,
    // Empty on purpose: expo-updates chooses updates by it, from a response header that nothing signs.
    metadata: {},
    // The commit, signed with the rest, is how Perry knows an update is no newer than himself.
    extra: { expoClient, perry: { commit } },
  };
  mkdirSync(join(out, "ios", runtimeVersion), { recursive: true });
  writeFileSync(join(out, "ios", runtimeVersion, "manifest.json"), JSON.stringify(manifest));
  console.log(`Phone update ${manifest.id}, commit ${commit.slice(0, 7)} of ${createdAt}, for native build ${runtimeVersion}: ${1 + others.length} files`);
} finally {
  rmSync(dist, { recursive: true, force: true });
}
