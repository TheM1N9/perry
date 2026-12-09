/**
 * The desktop app's "Open at login", kept where each OS keeps it and read back
 * from there, per user and without admin rights, as the pet's is
 * (scripts/pet.ts): a launchd agent on a Mac, an autostart entry on Linux, a
 * Run entry on Windows. Plain Node, so `perry uninstall` can remove it too.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** A Perry with its own PERRY_HOME (another checkout, a test) gets its own entry. */
const own = () => process.env.PERRY_HOME ? `-${createHash("sha256").update(process.env.PERRY_HOME).digest("hex").slice(0, 8)}` : "";
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const runValue = () => `Perry desktop${own()}`;
const label = () => `com.perry.desktop${own()}`;
const CARRIED_ENV = ["PERRY_HOME", "PERRY_PORT", "PERRY_BUN"];

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** A word of a desktop entry's Exec line: a literal % is written twice, or it reads as a field code. */
const desktopWord = (s) => `"${s.replace(/(["`$\\])/g, "\\$1").replace(/%/g, "%%")}"`;
const reg = (args) => spawnSync("reg", args, { stdio: "ignore", windowsHide: true, timeout: 10_000 }).status === 0;

function entryFile() {
  if (process.platform === "darwin") return join(homedir(), "Library", "LaunchAgents", `${label()}.plist`);
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "autostart", `perry-desktop${own()}.desktop`);
}

export function opensAtLogin() {
  return process.platform === "win32" ? reg(["query", RUN_KEY, "/v", runValue()]) : existsSync(entryFile());
}

/** `command` is the program and its arguments that open the app, hidden, at login. Whether it is now as asked. */
export function setOpenAtLogin(on, command = []) {
  if (process.platform === "win32") {
    if (!on) return !opensAtLogin() || reg(["delete", RUN_KEY, "/v", runValue(), "/f"]);
    return reg(["add", RUN_KEY, "/v", runValue(), "/t", "REG_SZ", "/d", command.map((word) => `"${word}"`).join(" "), "/f"]);
  }
  const file = entryFile();
  if (!on) {
    rmSync(file, { force: true });
    return true;
  }
  const env = Object.fromEntries(CARRIED_ENV.filter((name) => process.env[name]).map((name) => [name, process.env[name]]));
  mkdirSync(dirname(file), { recursive: true });
  if (process.platform === "darwin") {
    writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Perry's desktop app. Written by its "Open at login"; removed by turning that off. -->
<plist version="1.0">
<dict>
  <key>Label</key><string>${label()}</string>
  <key>ProgramArguments</key>
  <array>
${command.map((word) => `    <string>${xml(word)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`).join("\n")}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`);
    return true;
  }
  const prefix = Object.keys(env).length ? `env ${Object.entries(env).map(([k, v]) => desktopWord(`${k}=${v}`)).join(" ")} ` : "";
  writeFileSync(file, [
    "[Desktop Entry]",
    "# Perry's desktop app. Written by its \"Open at login\"; removed by turning that off.",
    "Type=Application",
    "Name=Perry",
    "Comment=Perry's dashboard, in its own window",
    `Exec=${prefix}${command.map(desktopWord).join(" ")}`,
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n"));
  return true;
}
