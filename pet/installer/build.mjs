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
 * its node_modules are left as they are. Nothing is signed with a certificate;
 * a Mac build is signed ad hoc, without which Apple Silicon calls it damaged.
 */

import { execSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Arch, Platform, build } from "electron-builder";
import sharp from "sharp";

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
const pet = json(join(PET, "package.json"));
const { version } = json(join(REPO, "package.json"));
/**
 * The commit this app is built from: "Set up Perry on this computer" (pet/desktop/setup.js) downloads Perry's
 * source at it, so the server set up beside the app is the one it was made with. None outside a git checkout.
 */
const commit = (() => {
  try {
    return execSync("git rev-parse HEAD", { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    // A source archive: setup takes the latest Perry instead.
    return null;
  }
})();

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

/** pet/ as the installed app, for one processor, in a folder of its own. */
function stage(arch) {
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
    ...(commit ? { perrySource: { commit } } : {}),
    scripts: undefined,
    dependencies,
    devDependencies: { electron },
  }, null, 2)}\n`);
  return dir;
}

const config = {
  appId: "app.perry.desktop",
  productName: "Perry",
  electronVersion: pet.dependencies.electron,
  directories: { output: join(DIST, "out"), buildResources: RESOURCES },
  artifactName: "Perry-${version}-${os}-${arch}.${ext}",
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
  // No update feed: Perry's installers don't update themselves.
  publish: null,
  mac: {
    category: "public.app-category.productivity",
    icon: join(RESOURCES, "icon-mac.png"),
    // Ad hoc, with no certificate. docs/desktop-install.md says what to change to sign and notarise.
    identity: "-",
    hardenedRuntime: false,
    notarize: false,
    extendInfo: {
      NSMicrophoneUsageDescription: "Perry listens when you talk to him, and when you ask him to take meeting notes.",
      NSAudioCaptureUsageDescription: "Perry hears the other side of a call to take meeting notes, when you ask him to.",
      NSLocalNetworkUsageDescription: "Perry connects to your Perry server on your own network.",
    },
  },
  win: { icon: join(RESOURCES, "icon.png") },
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
const [system, targets] = platform === "darwin" ? [Platform.MAC, ["dmg"]]
  : platform === "win32" ? [Platform.WINDOWS, ["nsis"]]
  : [Platform.LINUX, ["AppImage", "deb"]];
rmSync(join(DIST, "out"), { recursive: true, force: true });
for (const arch of archs) {
  const projectDir = stage(arch);
  // A copy each time: electron-builder rewrites the config it is given, which broke the second Mac build.
  await build({ projectDir, config: structuredClone(config), targets: system.createTarget(targets, Arch[arch]), publish: "never" });
}
