#!/usr/bin/env bun
/**
 * `bun scripts/pack-cli.ts <prebuilt> --out <folder>`: the perry command's release archive for this computer's system
 * and processor, from Perry prebuilt (scripts/build-artifact.ts) and the Node.js this runs beside: perry-<target>.tar.gz
 * (perry-win32-x64.zip on Windows), and its SHA-256 beside it in <archive>.sha256. install.sh and install.ps1 install it
 * into ~/.perry/runtime/versions/<version>.
 *
 *   perry/                  Perry prebuilt, as built
 *   perry/node/             Node.js and its npm (which installs engines' CLIs), from Node's own build
 *   perry/bin/perry         the command, run with that Node (perry.cmd on Windows)
 *
 * PERRY_NODE names the Node to take; else the one on PATH. Nothing needs Bun or pnpm once it is unpacked.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const args = process.argv.slice(2);
const PREBUILT = resolve(args.find((arg, i) => !arg.startsWith("--") && args[i - 1] !== "--out") ?? "");
const OUT = resolve(args.includes("--out") ? args[args.indexOf("--out") + 1] : ".");
const windows = process.platform === "win32";
const fail = (text: string): never => {
  console.error(`\n✗ ${text}`);
  process.exit(1);
};
if (!existsSync(join(PREBUILT, "server.js")) || !existsSync(join(PREBUILT, "perry-artifact.json"))) fail(`${PREBUILT} is not Perry prebuilt (scripts/build-artifact.ts)`);
const artifact = JSON.parse(readFileSync(join(PREBUILT, "perry-artifact.json"), "utf8")) as { version: string; platform: string; arch: string };
const target = `${artifact.platform}-${artifact.arch}`;
if (target !== `${process.platform}-${process.arch}`) fail(`${PREBUILT} was built for ${target}, and its Node comes from this ${process.platform}-${process.arch} computer`);

// Node's own build, as nodejs.org lays it out: bin/node and lib/node_modules/npm, or node.exe and node_modules\npm.
const which = spawnSync(windows ? "where" : "which", ["node"], { encoding: "utf8" });
const nodeExe = realpathSync(process.env.PERRY_NODE || which.stdout.split(/\r?\n/)[0]?.trim() || fail("No Node.js on PATH; set PERRY_NODE"));
const nodeHome = windows ? dirname(nodeExe) : dirname(dirname(nodeExe));
const npmHome = windows ? join(nodeHome, "node_modules", "npm") : join(nodeHome, "lib", "node_modules", "npm");
if (!existsSync(join(npmHome, "bin", "npm-cli.js"))) fail(`No npm beside ${nodeExe} (looked in ${npmHome})`);
const nodeVersion = spawnSync(nodeExe, ["--version"], { encoding: "utf8" }).stdout.trim();

const stage = mkdtempSync(join(tmpdir(), "perry-cli-"));
const root = join(stage, "perry");
console.log(`▸ Perry ${artifact.version} for ${target}, with Node ${nodeVersion}`);
cpSync(PREBUILT, root, { recursive: true, verbatimSymlinks: true });

if (windows) {
  mkdirSync(join(root, "node"), { recursive: true });
  cpSync(nodeExe, join(root, "node", "node.exe"));
  cpSync(npmHome, join(root, "node", "node_modules", "npm"), { recursive: true });
  for (const name of ["npm", "npm.cmd", "npx", "npx.cmd"]) if (existsSync(join(nodeHome, name))) cpSync(join(nodeHome, name), join(root, "node", name));
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "bin", "perry.cmd"), [
    "@echo off",
    "rem Perry's command, in a release of it: its own Node runs it (scripts/pack-cli.ts).",
    "setlocal",
    'set "HERE=%~dp0.."',
    'set "PATH=%HERE%\\node;%PATH%"',
    '"%HERE%\\node\\node.exe" "%HERE%\\scripts\\perry.mjs" %*',
    "exit /b %ERRORLEVEL%",
    "",
  ].join("\r\n"));
} else {
  mkdirSync(join(root, "node", "bin"), { recursive: true });
  cpSync(nodeExe, join(root, "node", "bin", "node"));
  chmodSync(join(root, "node", "bin", "node"), 0o755);
  cpSync(npmHome, join(root, "node", "lib", "node_modules", "npm"), { recursive: true });
  // npm and npx run npm's scripts on this Node: scripts rather than the links Node's own build has, since a release
  // holds no link (the desktop app carries it, and an installer may not pack one).
  for (const [name, script] of [["npm", "npm-cli.js"], ["npx", "npx-cli.js"]]) {
    writeFileSync(join(root, "node", "bin", name), [
      "#!/bin/sh",
      'here=$(cd "$(dirname "$0")" && pwd -P)',
      `exec "$here/node" "$here/../lib/node_modules/npm/bin/${script}" "$@"`,
      "",
    ].join("\n"), { mode: 0o755 });
  }
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "bin", "perry"), [
    "#!/bin/sh",
    "# Perry's command, in a release of it: its own Node runs it (scripts/pack-cli.ts).",
    'here=$(cd "$(dirname "$0")/.." && pwd -P)',
    // Its Node and npm first, for Perry alone: what he starts (an engine's install, the service) finds them.
    'PATH="$here/node/bin:$PATH"; export PATH',
    'exec "$here/node/bin/node" "$here/scripts/perry.mjs" "$@"',
    "",
  ].join("\n"), { mode: 0o755 });
}
for (const name of ["LICENSE", "NOTICE"]) if (existsSync(join(nodeHome, name)) && !existsSync(join(root, "node", name))) cpSync(join(nodeHome, name), join(root, "node", name));
writeFileSync(join(root, "perry-artifact.json"), `${JSON.stringify({ ...artifact, node: nodeVersion }, null, 2)}\n`);

// --- The archive, and its checksum ----------------------------------------------------

mkdirSync(OUT, { recursive: true });
const archive = join(OUT, windows ? `perry-${target}.zip` : `perry-${target}.tar.gz`);
rmSync(archive, { force: true });
// Windows' own tar (bsdtar) writes a zip, which Windows opens without extra tools; Git's tar, if earlier on PATH, cannot.
const tar = windows ? join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
const packed = spawnSync(tar, windows ? ["-a", "-cf", archive, "-C", stage, "perry"] : ["-czf", archive, "-C", stage, "perry"], { stdio: "inherit" });
if (packed.status !== 0) fail(`${tar} could not pack ${archive}`);
rmSync(stage, { recursive: true, force: true });

const hash = createHash("sha256");
await new Promise<void>((done, failed) => createReadStream(archive).on("data", (chunk) => hash.update(chunk)).on("end", done).on("error", failed));
const sum = `${hash.digest("hex")}  ${basename(archive)}\n`;
writeFileSync(`${archive}.sha256`, sum);
console.log(`✓ ${archive}\n  ${sum.trim()}`);
