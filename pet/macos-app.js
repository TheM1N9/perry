import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const NAME = "Perry Pet";
const BUNDLE_ID = "com.perry.pet.launcher";
const marker = (app) => join(app, "Contents", "Resources", "perry-launcher.json");
const shellWord = (value) => `'${value.replaceAll("'", "'\\''")}'`;

const applications = (suffix) => suffix ? [join(homedir(), "Applications")] : ["/Applications", join(homedir(), "Applications")];

function owned(app, id) {
  try {
    if (!lstatSync(app).isDirectory()) return null;
    const config = JSON.parse(readFileSync(marker(app), "utf8"));
    return config.id === id && typeof config.pet === "string" ? config : null;
  } catch { return null; }
}

function makeApp(app, config, title) {
  const command = ["/usr/bin/env", "-u", "ELECTRON_RUN_AS_NODE", "/usr/bin/open", "-n", "-g", "-a", config.electron,
    ...Object.entries(config.env).flatMap(([name, value]) => ["--env", `${name}=${value}`]), "--args", config.pet].map(shellWord).join(" ");
  const script = `on run
  try
    do shell script ${JSON.stringify(command)}
  on error
    display alert "Perry Pet could not start" message "Open the Perry app and turn on Desktop pet from its menu, or pair this Mac again from Perry's Settings → Desktop pet."
  end try
end run`;
  execFileSync("/usr/bin/osacompile", ["-o", app, "-e", script], { stdio: "pipe" });
  const contents = join(app, "Contents");
  // The compiled applet supplies the native executable. LaunchServices reads these keys.
  writeFileSync(join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>applet</string>
  <key>CFBundleIdentifier</key><string>${config.id}</string>
  <key>CFBundleName</key><string>${title}</string>
  <key>CFBundleDisplayName</key><string>${title}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleIconFile</key><string>applet.icns</string>
  <key>LSUIElement</key><true/>
  <key>OSAAppletShowStartupScreen</key><false/>
</dict></plist>
`);
  // The app's icon on Apple's grid, its rounded square at 412 of 512 with a clear margin: sips pads with
  // transparency, and writes an icon no larger than 512.
  const icon = join(contents, "Resources", "applet.png");
  execFileSync("/usr/bin/sips", ["-Z", "412", "-p", "512", "512", join(config.pet, "app-icon.png"), "--out", icon], { stdio: "pipe" });
  execFileSync("/usr/bin/sips", ["-s", "format", "icns", icon, "--out", join(contents, "Resources", "applet.icns")], { stdio: "pipe" });
  rmSync(icon);
  writeFileSync(marker(app), JSON.stringify(config));
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", app], { stdio: "pipe" });
}

/** Add a Finder launcher while keeping Electron and its macOS permissions on the same app bundle. */
export function installMacPetLauncher(petDir, program, suffix = "") {
  if (process.platform !== "darwin") return null;
  const original = program.match(/^(.*\.app)\/Contents\/MacOS\//)?.[1];
  if (!original) return null;
  // pnpm's direct link follows Electron upgrades without retaining a versioned store path.
  const electronLink = join(petDir, "node_modules", "electron", "dist", "Electron.app");
  const config = {
    version: 1, id: BUNDLE_ID + suffix, pet: petDir, electron: existsSync(electronLink) ? electronLink : original,
    env: {
      ...(process.env.PERRY_HOME ? { PERRY_HOME: resolve(process.env.PERRY_HOME) } : {}),
      ...(process.env.PERRY_PORT ? { PERRY_PORT: process.env.PERRY_PORT } : {}),
    },
  };
  const title = NAME + suffix;
  const candidates = applications(suffix).map(dir => ({ dir, app: join(dir, `${title}.app`) }));
  // Reuse an existing location even if the system Applications later becomes writable.
  const existing = candidates.find(({ app }) => owned(app, config.id));
  for (const { dir, app } of existing ? [existing] : candidates) {
    let temp;
    try {
      const previous = owned(app, config.id);
      if (!previous && lstatSync(app, { throwIfNoEntry: false })) continue;
      if (previous && JSON.stringify(previous) === JSON.stringify(config) && existsSync(join(app, "Contents", "MacOS", "applet"))) return app;
      mkdirSync(dir, { recursive: true });
      temp = mkdtempSync(join(dir, ".perry-launcher-"));
      const next = join(temp, `${title}.app`);
      const backup = join(temp, "previous.app");
      makeApp(next, config, title);
      if (previous) renameSync(app, backup);
      try { renameSync(next, app); }
      catch (error) {
        if (previous) {
          // Preserve the old bundle if somebody replaced the entry while we were installing it.
          const saved = temp;
          temp = undefined;
          renameSync(backup, app);
          temp = saved;
        }
        throw error;
      }
      return app;
    } catch { /* Try the user's Applications if the system directory is unavailable. */ }
    finally { if (temp) rmSync(temp, { recursive: true, force: true }); }
  }
  return null;
}

export function removeMacPetLauncher(petDir, suffix = "") {
  if (process.platform !== "darwin") return true;
  let removed = true;
  for (const dir of applications(suffix)) {
    const app = join(dir, `${NAME}${suffix}.app`);
    try {
      if (owned(app, BUNDLE_ID + suffix)?.pet === petDir) rmSync(app, { recursive: true, force: true });
    } catch { removed = false; }
  }
  return removed;
}
