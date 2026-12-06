/**
 * Builds the Perry desktop app's installers for the system this runs on
 * (docs/desktop-install.md), into pet/installer/dist/out:
 *
 *   macOS    a dmg for Apple Silicon and one for Intel
 *   Windows  an NSIS installer (x64)
 *   Linux    an AppImage and a deb (x64)
 *
 *   pnpm install --dir pet/installer --frozen-lockfile
 *   pnpm --dir pet/installer run dist            (a Mac: --arm64 or --x64 for just one)
 *
 * The app is pet/ itself, copied to dist/app-<arch> with only what it needs to
 * run, installed there from pet's own lockfile for that processor. pet/ and
 * its node_modules are left as they are. Signed with the certificates given
 * (signing, below); without them, a Mac build is signed ad hoc, without which
 * Apple Silicon calls it damaged.
 *
 * PERRY_PREBUILT names a folder holding the perry command's release for each
 * system and processor built, as <platform>-<arch>/perry: Perry prebuilt with
 * a Node and npm of his own (scripts/pack-cli.ts; pet/desktop/release.js says
 * why). Each app carries its own in its resources, as `perry`, and
 * "Set up Perry on this computer" installs that, with nothing to download or
 * build. Without PERRY_PREBUILT the app carries none and downloads his
 * channel's newest release to set him up, as an app run from a checkout does.
 *
 * An app that carries Perry is his version (1.2.0 from a v1.2.0 tag, 1.2.0-nightly.41 from main), and updates itself
 * from that version's channel (pet/desktop/version.js, pet/desktop/updater.js): electron-builder names the channel's
 * address in the app's app-update.yml and writes the update files beside the installers (latest.yml, latest-mac.yml,
 * latest-linux.yml), which desktop.yml publishes with them. Installers are named without the version
 * (Perry-mac-arm64.dmg), so the same link always downloads the newest.
 */

import { execSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Arch, Platform, build } from "electron-builder";
import sharp from "sharp";
import { channelBase, channelOf, isVersion } from "../desktop/version.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PET = dirname(HERE);
const REPO = dirname(PET);
const DIST = join(HERE, "dist");
const RESOURCES = join(DIST, "resources");

const platform = process.platform;
const asked = process.argv.slice(2).map((arg) => arg.replace(/^--/, ""));
const archs = asked.length ? asked : platform === "darwin" ? ["arm64", "x64"] : ["x64"];
if (!["darwin", "win32", "linux"].includes(platform)) throw new Error(`No installer for ${platform}.`);
for (const arch of archs) if (!["arm64", "x64"].includes(arch)) throw new Error(`Not a processor this builds for: ${arch}`);

const json = (file) => JSON.parse(readFileSync(file, "utf8"));

/**
 * Signing (docs/desktop-install.md), from the certificates the owner adds as the repository's secrets, which
 * desktop.yml hands over as electron-builder's own variables. A secret not added comes through empty, and is no
 * certificate: without one, the app is unsigned (ad hoc on a Mac), as it always was.
 *
 *   macOS    CSC_LINK and CSC_KEY_PASSWORD: a Developer ID Application certificate (.p12, base64). Signed, the app runs
 *            under the hardened runtime (entitlements.mac.plist) and gets a zip beside each dmg, which is what an
 *            installed app updates itself from (Squirrel takes only a signed app). Notarised as well with APPLE_ID,
 *            APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID.
 *   Windows  CSC_LINK and CSC_KEY_PASSWORD: a code signing certificate (.pfx, base64); or Azure Trusted Signing, with
 *            AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET (an app registration allowed to sign) and
 *            AZURE_SIGNING_ENDPOINT, AZURE_SIGNING_ACCOUNT, AZURE_SIGNING_PROFILE and AZURE_SIGNING_PUBLISHER (the
 *            certificate's subject name).
 */
const APPLE = ["APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"];
const AZURE = ["AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "AZURE_SIGNING_ENDPOINT", "AZURE_SIGNING_ACCOUNT", "AZURE_SIGNING_PROFILE", "AZURE_SIGNING_PUBLISHER"];
for (const name of ["CSC_LINK", "CSC_KEY_PASSWORD", ...APPLE, ...AZURE]) if (!process.env[name]?.trim()) delete process.env[name];
const given = (names) => names.every((name) => process.env[name]);
const signing = {
  mac: platform === "darwin" && given(["CSC_LINK"]),
  notarized: platform === "darwin" && given(["CSC_LINK", ...APPLE]),
  windows: platform === "win32" && (given(["CSC_LINK"]) || given(AZURE)),
  azure: platform === "win32" && !given(["CSC_LINK"]) && given(AZURE),
};
if (platform === "darwin" && !signing.notarized && APPLE.some((name) => process.env[name])) {
  console.warn(`Not notarised: ${signing.mac ? APPLE.filter((name) => !process.env[name]).join(", ") : "CSC_LINK"} missing.`);
}
if (platform === "win32" && !signing.windows && AZURE.some((name) => process.env[name])) console.warn(`Not signed: ${AZURE.filter((name) => !process.env[name]).join(", ")} missing.`);
console.log(signing.mac ? `Signing with a Developer ID${signing.notarized ? ", and notarising" : ", not notarised"}` : signing.windows ? `Signing${signing.azure ? " with Azure Trusted Signing" : ""}` : "Not signed: no certificate given");

/** The Perry prebuilt this processor's app carries, checked to be for it; null without PERRY_PREBUILT. */
function prebuiltFor(arch) {
  if (!process.env.PERRY_PREBUILT) return null;
  const dir = join(process.env.PERRY_PREBUILT, `${platform}-${arch}`, "perry");
  if (!existsSync(join(dir, "perry-artifact.json"))) throw new Error(`No Perry prebuilt for ${platform}-${arch} in ${dir}.`);
  const built = json(join(dir, "perry-artifact.json"));
  if (built.platform !== platform || built.arch !== arch) throw new Error(`${dir} is Perry prebuilt for ${built.platform}-${built.arch}, not ${platform}-${arch}.`);
  // He runs on the Node he carries, whose npm installs engines (pet/desktop/release.js): the perry command's release.
  if (!existsSync(join(dir, "node", platform === "win32" ? "node.exe" : join("bin", "node")))) throw new Error(`${dir} has no Node of its own: an app carries the perry command's release.`);
  // electron-builder takes the app's version as a semantic version, and the app's updates compare them.
  if (!isVersion(built.version)) throw new Error(`${dir} is Perry ${built.version}, not a version an app can update from.`);
  return { dir, version: built.version };
}
const pet = json(join(PET, "package.json"));
const { version: repoVersion } = json(join(REPO, "package.json"));
/** The app's icons, from the dashboard's (app/icon.svg, the same platypus): pet/icon.png is only tray sized. */
async function icons() {
  mkdirSync(RESOURCES, { recursive: true });
  // Clipped to its rounded square (36 of its 152 units): his body pokes past the bottom corners, which shows at this size.
  const square = (size) => Buffer.from(`<svg width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${(36 * size) / 152}"/></svg>`);
  const art = (size) => sharp(join(REPO, "app", "icon.svg"), { density: (72 * size) / 152 }).resize(size, size)
    .composite([{ input: square(size), blend: "dest-in" }]).png();
  await art(1024).toFile(join(RESOURCES, "icon.png"));
  // Linux desktops look for the standard sizes, each under its own name.
  mkdirSync(join(RESOURCES, "icons"), { recursive: true });
  for (const size of [16, 32, 48, 64, 128, 256, 512]) await art(size).toFile(join(RESOURCES, "icons", `${size}x${size}.png`));
  // A Mac icon keeps a clear margin around its rounded square, as Apple's grid does.
  await sharp(await art(824).toBuffer())
    .extend({ top: 100, bottom: 100, left: 100, right: 100, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .toFile(join(RESOURCES, "icon-mac.png"));
}

/** pet/ as the installed app, for one processor, in a folder of its own: Perry's `version`. */
function stage(arch, version) {
  const dir = join(DIST, `app-${arch}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(PET)) {
    if (name === "node_modules" || name === "installer" || name.endsWith(".ts")) continue;
    cpSync(join(PET, name), join(dir, name), { recursive: true, filter: (source) => !source.endsWith(".ts") });
  }
  cpSync(join(HERE, "entry.js"), join(dir, "packaged.js"));
  for (const name of ["LICENSE", "NOTICE"]) cpSync(join(REPO, name), join(dir, name));

  // Real folders rather than pnpm's links, and the native packages for the processor being built, not this one.
  appendFileSync(join(dir, "pnpm-workspace.yaml"), [
    "",
    "nodeLinker: hoisted",
    "supportedArchitectures:",
    `  os: [${platform}]`,
    `  cpu: [${arch}]`,
    ...(platform === "linux" ? ["  libc: [glibc]"] : []),
    "",
  ].join("\n"));
  execSync("pnpm install --prod --frozen-lockfile", { cwd: dir, stdio: "inherit" });

  // ONNX Runtime ships every system's library in one package; the app needs one of them.
  const onnx = join(dir, "node_modules", "onnxruntime-node", "bin");
  for (const api of readdirSync(onnx)) {
    for (const os of readdirSync(join(onnx, api))) {
      for (const cpu of readdirSync(join(onnx, api, os))) {
        if (os !== platform || cpu !== arch) rmSync(join(onnx, api, os, cpu), { recursive: true, force: true });
      }
    }
    // Without its library, listening would fail on the owner's computer, long after a build that looked fine.
    // ONNX Runtime no longer ships one for Intel Macs, so that app has no transcription on the computer itself
    // (docs/desktop-install.md), as `perry pet` has none there.
    if (!existsSync(join(onnx, api, platform, arch)) && !(platform === "darwin" && arch === "x64")) {
      throw new Error(`ONNX Runtime has no library for ${platform} ${arch}.`);
    }
  }

  // electron-builder takes Electron as the runtime to wrap, never as a package to carry.
  const { electron, ...dependencies } = pet.dependencies;
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({
    ...pet,
    name: "perry-desktop",
    productName: "Perry",
    version,
    description: "Perry on your desktop: your assistant, your to-dos and your meeting notes.",
    author: { name: "Perry", email: "noreply@github.com" },
    homepage: "https://github.com/TheM1N9/perry",
    license: "MIT",
    main: "packaged.js",
    // The name its windows give the Linux desktop, to be matched with the installed launcher.
    desktopName: "perry-desktop.desktop",
    scripts: undefined,
    dependencies,
    devDependencies: { electron },
    // A signed Mac app can put a newer one in its own place (pet/desktop/updater.js); an unsigned one can't.
    ...(signing.mac ? { perryUpdates: { replaces: true } } : {}),
  }, null, 2)}\n`);
  return dir;
}

const config = {
  appId: "app.perry.desktop",
  productName: "Perry",
  electronVersion: pet.dependencies.electron,
  directories: { output: join(DIST, "out"), buildResources: RESOURCES },
  artifactName: "Perry-${os}-${arch}.${ext}",
  // transformers.js carries its own copy of the browser runtime inside its Node build, and never loads the package.
  files: ["**/*", "!pnpm-lock.yaml", "!pnpm-workspace.yaml", "!**/node_modules/onnxruntime-web/**"],
  // Libraries the system loads from disk, which it cannot do from inside app.asar.
  asarUnpack: [
    "**/node_modules/onnxruntime-node/bin/**",
    "**/node_modules/@img/**",
    "**/node_modules/uiohook-napi/prebuilds/**",
  ],
  // Both native packages ship builds for every system that work with any Electron (Node-API): nothing to compile.
  npmRebuild: false,
  // The update files' names come from the publish channel (latest), never from the version.
  detectUpdateChannel: false,
  // An app carrying Perry is given its channel's update feed below; one without (built from a checkout) has none.
  publish: null,
  mac: {
    category: "public.app-category.productivity",
    icon: join(RESOURCES, "icon-mac.png"),
    // Ad hoc, with no certificate; signed with the one given (signing, above), under the hardened runtime.
    ...(signing.mac ? {
      hardenedRuntime: true,
      entitlements: join(HERE, "entitlements.mac.plist"),
      entitlementsInherit: join(HERE, "entitlements.mac.plist"),
      notarize: signing.notarized,
    } : { identity: "-", hardenedRuntime: false, notarize: false }),
    extendInfo: {
      NSMicrophoneUsageDescription: "Perry listens when you talk to him, and when you ask him to take meeting notes.",
      NSAudioCaptureUsageDescription: "Perry hears the other side of a call to take meeting notes, when you ask him to.",
      NSLocalNetworkUsageDescription: "Perry connects to your Perry server on your own network.",
    },
  },
  win: {
    icon: join(RESOURCES, "icon.png"),
    ...(signing.azure ? {
      azureSignOptions: {
        publisherName: process.env.AZURE_SIGNING_PUBLISHER,
        endpoint: process.env.AZURE_SIGNING_ENDPOINT,
        codeSigningAccountName: process.env.AZURE_SIGNING_ACCOUNT,
        certificateProfileName: process.env.AZURE_SIGNING_PROFILE,
      },
    } : {}),
  },
  // Per user, no administrator prompt.
  nsis: { oneClick: true, perMachine: false },
  linux: {
    // Not "perry": that command is Perry's own CLI.
    executableName: "perry-desktop",
    syncDesktopName: true,
    icon: join(RESOURCES, "icons"),
    category: "Utility",
    synopsis: "Perry on your desktop",
    maintainer: "Perry <noreply@github.com>",
  },
  deb: {
    packageName: "perry-desktop",
    // What Electron loads, under the names both older and current Debian and Ubuntu answer to.
    depends: ["libasound2t64 | libasound2", "libatspi2.0-0t64 | libatspi2.0-0", "libgbm1", "libgtk-3-0t64 | libgtk-3-0",
      "libnotify4", "libnss3", "libsecret-1-0", "libuuid1", "libxss1", "libxtst6", "xdg-utils"],
  },
  // The AppImage runtime that needs no libfuse2, which current Ubuntu and Fedora don't install.
  toolsets: { appimage: "1.0.3" },
};

await icons();
// A signed Mac app updates itself from a zip; the dmg is for a first install.
const [system, targets] = platform === "darwin" ? [Platform.MAC, signing.mac ? ["dmg", "zip"] : ["dmg"]]
  : platform === "win32" ? [Platform.WINDOWS, ["nsis"]]
  : [Platform.LINUX, ["AppImage", "deb"]];
rmSync(join(DIST, "out"), { recursive: true, force: true });
/** latest-mac.yml as the first Mac build wrote it: each build writes its own processor's, and the second adds to it. */
let macInfo = "";
const macUpdates = join(DIST, "out", "latest-mac.yml");
/** An update file's `files:` list, as electron-builder writes it (two-space indented entries). */
const filesList = (text) => /^files:\n((?:[ ]{2}.*\n)+)/m.exec(text)?.[1] ?? "";
for (const arch of archs) {
  const prebuilt = prebuiltFor(arch);
  if (prebuilt) console.log(`Carrying Perry ${prebuilt.version} for ${platform}-${arch}`);
  else console.warn(`No PERRY_PREBUILT: the ${arch} app carries no Perry, and downloads his channel's newest release to set him up.`);
  const projectDir = stage(arch, prebuilt?.version ?? repoVersion);
  // A copy each time: electron-builder rewrites the config it is given, which broke the second Mac build.
  const own = structuredClone(config);
  // Where this version's channel publishes; electron-updater reads it from app-update.yml (pet/desktop/updater.js).
  // Each channel has an address of its own, so both name their update files latest*.yml: electron-builder would
  // otherwise name a pre-release's after its first word (nightly.yml), and the app looks for latest*.yml.
  if (prebuilt) own.publish = { provider: "generic", url: channelBase(channelOf(prebuilt.version)), channel: "latest" };
  // Copied in as it is once the app is packed, before it is signed and made into installers: electron-builder's own
  // copying (extraResources) leaves every node_modules folder out, and a Perry run from inside this checkout would
  // still find his packages, in the checkout's.
  if (prebuilt) {
    own.afterPack = ({ appOutDir, packager }) => {
      const resources = platform === "darwin" ? join(appOutDir, `${packager.appInfo.productFilename}.app`, "Contents", "Resources") : join(appOutDir, "resources");
      cpSync(prebuilt.dir, join(resources, "perry"), { recursive: true, verbatimSymlinks: true });
    };
  }
  await build({ projectDir, config: own, targets: system.createTarget(targets, Arch[arch]), publish: "never" });
  if (platform === "darwin" && existsSync(macUpdates)) {
    const written = readFileSync(macUpdates, "utf8");
    if (macInfo) writeFileSync(macUpdates, macInfo.replace(filesList(macInfo), `${filesList(macInfo)}${filesList(written)}`));
    macInfo = readFileSync(macUpdates, "utf8");
  }
}
