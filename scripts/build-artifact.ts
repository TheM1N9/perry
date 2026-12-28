#!/usr/bin/env bun
/**
 * `bun scripts/build-artifact.ts [--out <dir>] [--skip-next]`: Perry prebuilt, for this computer's system and
 * processor, the one build both the desktop app and the release archive run. Nothing in it is compiled or installed
 * where it runs, and Node (or the desktop app's Electron, as Node) runs all of it.
 *
 * Laid out as a checkout is, so what finds a file from Perry's folder finds it here too (runner/home.ts perryRoot):
 *
 *   server.js, .next/, public/  the dashboard: Next's standalone server and the files it serves
 *   node_modules/               the packages all of it loads, and no others (traced, as Next traces its own)
 *   runner/index.mjs …          the runner, its MCP bridge and engine downloader, bundled from their TypeScript,
 *                               with the terminal's pty-host.cjs and opencode's permission plugin as they are
 *   scripts/perry.mjs …         the perry command and the scripts it runs (setup, service, doctor, pair)
 *   server/*-worker.mjs         the dashboard's model workers, started from its folder
 *   skills/                     the skills Perry ships with
 *   phone-app/                  the iPhone app's update from the same commit, signed, when there is one
 *   perry-artifact.json         which Perry this is, and what it was built for
 *
 * Perry's own code is bundled; every package stays a package, loaded from node_modules the way it was written to be.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const OUT = resolve(args.includes("--out") ? args[args.indexOf("--out") + 1] : join(ROOT, "dist", "perry"));
const STANDALONE = join(ROOT, ".next", "standalone");

const step = (text: string) => console.log(`\n▸ ${text}`);
const fail = (text: string): never => {
  console.error(`\n✗ ${text}`);
  process.exit(1);
};

/** The scripts Node runs, each bundled to a .mjs beside where its .ts is. */
const ENTRIES = [
  "runner/index.ts", "runner/mcp-bridge.ts", "runner/engine-download.ts",
  "scripts/perry.ts", "scripts/setup.ts", "scripts/service.ts", "scripts/doctor.ts", "scripts/pair.ts", "scripts/telemetry.ts",
  "scripts/worker-supervisor.ts",
];
/** Files used as they are: started by path, or read from Perry's folder. */
const AS_IS = ["runner/pty-host.cjs", "runner/engines/opencode-permissions", "skills", "server/embed-worker.mjs", "server/dictation-worker.mjs", "server/speech", "server/whatsapp-voice-worker.mjs", "server/meeting-piece-worker.mjs", "server/anywhere-worker.mjs", "scripts/windows-launcher.cs", "scripts/windows-browser-import.cs", "LICENSE", "NOTICE"];

/**
 * The packages Next's server leaves external, each found by a hashed name in <dir>/.next/node_modules linked to the
 * package in <dir>/node_modules: hashed name → package name. A link leading elsewhere is no such name.
 */
function hashedNames(dir: string): Map<string, string> {
  const aliases = join(dir, ".next", "node_modules");
  const names = new Map<string, string>();
  for (const file of existsSync(aliases) ? readdirSync(aliases, { recursive: true, encoding: "utf8" }) : []) {
    const path = join(aliases, file);
    if (!lstatSync(path).isSymbolicLink()) continue;
    const alias = file.split(sep).join("/");
    const name = /^(.+)-[0-9a-f]{16}$/.exec(alias)?.[1];
    const real = join(dir, "node_modules", ...(name ?? "").split("/"));
    // Windows hands a junction's target over absolute: compared by where each leads.
    if (!name || !existsSync(path) || !existsSync(real) || realpathSync(path) !== realpathSync(real)) continue;
    names.set(alias, name);
  }
  return names;
}

/** Each hashed name in quotes, alone or with a subpath after it: (quote)(hashed name)(subpath). */
const hashedImports = (names: Map<string, string>) => new RegExp(`(["'\`])(${[...names.keys()].map((alias) => alias.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|")})((?:/[^"'\`]*)?)(?=["'\`])`, "g");

// --- The dashboard ---------------------------------------------------------------

if (!args.includes("--skip-next")) {
  step("Building the dashboard (next build, standalone)");
  const built = spawnSync(process.env.PERRY_NODE || "node", [join(ROOT, "node_modules", "next", "dist", "bin", "next"), "build"], {
    cwd: ROOT,
    env: { ...process.env, PERRY_STANDALONE: "1", NEXT_TELEMETRY_DISABLED: "1" },
    stdio: "inherit",
  });
  if (built.status !== 0) fail("next build failed");
}
if (!existsSync(join(STANDALONE, "server.js"))) fail(`No ${relative(ROOT, STANDALONE)}/server.js: build with PERRY_STANDALONE=1 first`);

step(`Laying Perry out in ${OUT}`);
// Emptied first, so never a folder with more in it than a build: the checkout, a folder above it, or a home.
const holdsCheckout = !relative(OUT, ROOT).startsWith("..") && !isAbsolute(relative(OUT, ROOT));
if ([homedir(), dirname(OUT)].some((dir) => resolve(dir) === OUT) || holdsCheckout) fail(`Not building into ${OUT}: choose an empty folder of its own`);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
// Its symlinks (pnpm's node_modules) kept as links, relative as Next wrote them.
cpSync(STANDALONE, OUT, { recursive: true, verbatimSymlinks: true });
cpSync(join(ROOT, ".next", "static"), join(OUT, ".next", "static"), { recursive: true });
if (existsSync(join(ROOT, "public"))) cpSync(join(ROOT, "public"), join(OUT, "public"), { recursive: true });
// Traced along with code that reads a folder it is handed, which Next cannot see into, but never loaded; and a .git
// here would have Perry take this for a checkout and update it with git.
for (const stray of [".git", "artifacts", "site", "mobile", "film", "docs", "evals", join("pet", "installer")]) rmSync(join(OUT, stray), { recursive: true, force: true });

// --- Perry's scripts ------------------------------------------------------------

step("Bundling the runner and the perry command");
// Bundled inside the checkout first, so the tracer finds their packages where Node would: its node_modules.
const STAGE = join(ROOT, ".next", "perry-bundles");
rmSync(STAGE, { recursive: true, force: true });
// Bun's bundler, as this script runs on Bun: Perry's TypeScript in, one ES module for Node out, packages left as imports.
for (const entry of ENTRIES) {
  const target = join(STAGE, entry.replace(/\.ts$/, ".mjs"));
  const built = spawnSync(process.execPath, ["build", join(ROOT, entry), "--target=node", "--format=esm", "--packages=external", `--outfile=${target}`], { cwd: ROOT, encoding: "utf8" });
  if (built.status !== 0) fail(`Bundling ${entry} failed:\n${built.stdout}${built.stderr}`);
}

// --- The packages they load -----------------------------------------------------------

step("Tracing the packages the runner, the scripts and the workers load");
// Next's own tracer (@vercel/nft), the one that chose the dashboard's node_modules.
const { nodeFileTrace } = createRequire(join(ROOT, "node_modules", "next", "package.json"))("next/dist/compiled/@vercel/nft") as {
  nodeFileTrace: (files: string[], options: {
    base: string; processCwd: string; ignore: (path: string) => boolean; readFile: (path: string) => Promise<string | null>;
  }) => Promise<{ fileList: Set<string> }>;
};
// The dashboard's compiled server too: Turbopack's own traces name a package it requires at run time (Next's route
// runtime among them) only by its folder, which pnpm makes a link, and the files in it are then left out.
const serverChunks = readdirSync(join(ROOT, ".next", "server"), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".js")).map((file) => join(ROOT, ".next", "server", file));
// And what it imports by a hashed name: its runtime's import, which no tracer reads, so Next's own traces may keep no
// more of such a package than its package.json (shiki, imported only by subpaths).
const standaloneNames = hashedNames(STANDALONE);
const external = new Set<string>();
if (standaloneNames.size) {
  const resolveFromRoot = createRequire(join(ROOT, "package.json")).resolve;
  for (const chunk of serverChunks) {
    for (const [, , alias, subpath] of readFileSync(chunk, "utf8").matchAll(hashedImports(standaloneNames))) {
      const request = `${standaloneNames.get(alias)}${subpath}`;
      try { external.add(resolveFromRoot(request)); } catch { external.add(fileURLToPath(import.meta.resolve(request))); }
    }
  }
}
const { fileList } = await nodeFileTrace([
  ...serverChunks,
  ...external,
  ...ENTRIES.map((entry) => join(STAGE, entry.replace(/\.ts$/, ".mjs"))),
  ...AS_IS.filter((path) => /\.[cm]?js$/.test(path)).map((path) => join(ROOT, path)),
  join(ROOT, "runner", "engines", "opencode-permissions", "index.js"),
], {
  base: ROOT,
  processCwd: ROOT,
  // A path it guessed from code that builds one (a home's Documents folder, on Windows) is nothing Perry ships.
  ignore: (path) => path.startsWith("..") || isAbsolute(path),
  // As Next traces: what cannot be read as a file (gone, or a folder) is read as empty, rather than ending the trace.
  readFile: async (path) => {
    try { return await readFile(path, "utf8"); } catch (error) { if (missing(error)) return ""; throw error; }
  },
});

/** Not there, or a folder where a file was expected: what the tracer may name without it being an error. */
function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && ["ENOENT", "EISDIR", "ENOTDIR"].includes(String(error.code));
}

let added = 0;
for (const file of [...fileList].sort()) {
  if (!file.startsWith(`node_modules${sep}`) && !file.startsWith("node_modules/")) continue;
  const from = join(ROOT, file);
  const to = join(OUT, file);
  const there = (() => { try { return lstatSync(to); } catch { return null; } })();
  if (there) continue;
  // Named in the trace, read as empty because it is not there: nothing to copy.
  const stats = (() => { try { return lstatSync(from); } catch (error) { if (missing(error)) return null; throw error; } })();
  if (!stats) continue;
  mkdirSync(dirname(to), { recursive: true });
  if (stats.isSymbolicLink()) symlinkSync(readlinkSync(from), to, process.platform === "win32" && statSync(from).isDirectory() ? "junction" : undefined);
  else if (stats.isFile()) cpSync(from, to);
  else continue;
  added++;
}
console.log(`  ${added} files added to node_modules`);
for (const entry of ENTRIES) cpSync(join(STAGE, entry.replace(/\.ts$/, ".mjs")), join(OUT, entry.replace(/\.ts$/, ".mjs")));
rmSync(STAGE, { recursive: true, force: true });
for (const path of AS_IS) cpSync(join(ROOT, path), join(OUT, path), { recursive: true });

if (process.platform === "win32") {
  step("Building the Windows background launcher");
  const { compileWindowsLauncher } = await import("./service");
  if (!compileWindowsLauncher(OUT, join(OUT, "scripts", "windows-launcher.exe"))) fail("Could not build the Windows launcher");
}

// The iPhone app's update (desktop.yml's phone jobs), which this Perry serves as it is (server/phone-app.ts).
if (process.env.PERRY_PHONE_APP) cpSync(process.env.PERRY_PHONE_APP, join(OUT, "phone-app"), { recursive: true });

// Live dictation on a Mac (server/live-dictation.ts), signed with the app it goes in. Without it (tools older than
// macOS 26's) Whisper writes dictation down, so the build goes on.
if (process.platform === "darwin") {
  step("Building the dictation helper");
  const made = spawnSync("/usr/bin/xcrun", ["swiftc", "-parse-as-library", "-O", "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos26.0`,
    join(ROOT, "server", "speech", "Speech.swift"), "-o", join(OUT, "server", "speech", "perry-speech")], { encoding: "utf8" });
  if (made.status !== 0) console.log(`  not built, so dictation uses Whisper: ${(made.stderr || "no Swift compiler").trim().split("\n")[0]}`);
}

// --- This system only -------------------------------------------------------------

step("Keeping this system's native files");
const platformArch = `${process.platform}-${process.arch}`;
// node-pty finds its native module by a path it puts together (lib/utils.js loadNativeModule), which no tracer follows:
// the one built here from source (Linux), or this system's prebuilt one (macOS, Windows).
const ptys = [...fileList].filter((file) => /(^|[\\/])node-pty[\\/]package\.json$/.test(file)).map((file) => dirname(file));
if (!ptys.length) fail("node-pty was not traced: the terminal would not open");
const buildLeftovers = /([\\/](obj\.target|\.deps|obj)([\\/]|$))|\.(o|d|a|mk|lib|exp|pdb|iobj|ipdb|tlog|lastbuildstate)$/;
for (const pty of ptys) {
  const prebuilds = join(OUT, pty, "prebuilds");
  for (const name of existsSync(prebuilds) ? readdirSync(prebuilds) : []) if (name !== platformArch) rmSync(join(prebuilds, name), { recursive: true, force: true });
  // Its lib too, whole: on Windows it starts lib/worker/conoutSocketWorker.js (a terminal's output) and
  // lib/conpty_console_list_agent.js by paths it puts together, which the tracer leaves out.
  const lib = join(ROOT, pty, "lib");
  cpSync(lib, join(OUT, pty, "lib"), { recursive: true, filter: (path) => !/\.(map|ts)$/.test(path) && !/(^|[\\/])tests?([\\/]|$)|\.test\.js$/.test(relative(lib, path)) });
  for (const dir of [join("build", "Release"), join("prebuilds", platformArch)]) {
    if (existsSync(join(ROOT, pty, dir))) cpSync(join(ROOT, pty, dir), join(OUT, pty, dir), { recursive: true, filter: (path) => !buildLeftovers.test(path) });
    // pnpm and some archivers drop the execute bit node-pty needs to start a shell on a Mac (runner/pty-host.cjs).
    if (existsSync(join(OUT, pty, dir, "spawn-helper"))) chmodSync(join(OUT, pty, dir, "spawn-helper"), 0o755);
  }
  if (![join("build", "Release", "pty.node"), join("prebuilds", platformArch, "pty.node")].some((file) => existsSync(join(OUT, pty, file)))) {
    fail(`node-pty has no native module for ${platformArch} in ${join(ROOT, pty)}: install with its build allowed (pnpm onlyBuiltDependencies)`);
  }
}
// The embedding model's runtime ships every system's library; this one's is all it loads.
for (const file of [...fileList].filter((path) => /(^|[\\/])onnxruntime-node[\\/]package\.json$/.test(path))) {
  const bin = join(OUT, dirname(file), "bin");
  for (const napi of existsSync(bin) ? readdirSync(bin) : []) {
    for (const system of readdirSync(join(bin, napi))) {
      if (system !== process.platform) rmSync(join(bin, napi, system), { recursive: true, force: true });
      else for (const arch of readdirSync(join(bin, napi, system))) if (arch !== process.arch) rmSync(join(bin, napi, system, arch), { recursive: true, force: true });
    }
  }
}

// --- No links --------------------------------------------------------------------------

step("Leaving no links in it");
// A link is what an installer can't always pack (the Windows one's 7-Zip is refused it) nor every system copy, so
// Perry holds none. Next's server finds a package it leaves external by a hashed name in .next/node_modules, linked to
// the package (there in case the bare name finds another from .next/server); here the bare name finds that same one,
// node_modules being Perry's own and flat, so its chunks ask for that name and the links go.
const aliases = join(OUT, ".next", "node_modules");
const aliasNames = hashedNames(OUT);
if (aliasNames.size) {
  if (existsSync(join(OUT, ".next", "server", "node_modules")) || existsSync(join(OUT, ".next", "server", "chunks", "node_modules"))) fail("A node_modules in .next/server would take the bare names");
  let rewritten = 0;
  const requests = new Set<string>();
  for (const file of readdirSync(join(OUT, ".next", "server"), { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".js")) continue;
    const path = join(OUT, ".next", "server", file);
    const code = readFileSync(path, "utf8");
    const next = code.replace(hashedImports(aliasNames), (_, quote: string, alias: string, subpath: string) => {
      requests.add(`${aliasNames.get(alias)}${subpath}`);
      return `${quote}${aliasNames.get(alias)}${subpath}`;
    });
    if (next !== code) { writeFileSync(path, next); rewritten++; }
  }
  for (const alias of aliasNames.keys()) rmSync(join(aliases, ...alias.split("/")), { force: true });
  // Each found from the server's chunks, in Perry's own node_modules.
  const fromServer = createRequire(join(OUT, ".next", "server", "chunks", "index.js")).resolve;
  const unfound = [...requests].filter((request) => {
    try { return !fromServer(request).startsWith(join(OUT, "node_modules")); } catch { return true; }
  });
  if (unfound.length) fail(`The dashboard's server would not find ${unfound.join(", ")} in ${join(OUT, "node_modules")}`);
  console.log(`  ${aliasNames.size} external packages asked for by name, in ${rewritten} chunks`);
}
// Any other link: a copy of what it names.
const links = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  return entry.isSymbolicLink() ? [path] : entry.isDirectory() ? links(path) : [];
});
for (const link of links(OUT)) {
  const target = existsSync(link) ? realpathSync(link) : null;
  rmSync(link, { force: true });
  // One leading nowhere led nowhere before as well.
  if (!target) { console.log(`  ${relative(OUT, link)} dropped: it leads nowhere`); continue; }
  cpSync(target, link, { recursive: true, dereference: true });
  console.log(`  ${relative(OUT, link)} copied from ${relative(OUT, target)}`);
}
if (links(OUT).length) fail(`Links left in ${OUT}: ${links(OUT).map((link) => relative(OUT, link)).join(", ")}`);

// --- Which Perry ----------------------------------------------------------------------

const commit = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout?.trim() || "unknown";
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
const artifact = {
  // CI names a release's (prebuilt.yml): 1.2.0 from a tag, 1.2.0-nightly.<run> from main. Otherwise the commit, after a
  // letter so the version stays a semantic one whatever its digits (pet/desktop/version.js).
  version: process.env.PERRY_VERSION || `${pkg.version}-g${commit.slice(0, 7)}`,
  commit,
  platform: process.platform,
  arch: process.arch,
  builtAt: new Date().toISOString(),
};
writeFileSync(join(OUT, "perry-artifact.json"), `${JSON.stringify(artifact, null, 2)}\n`);
console.log(`\n✓ Perry ${artifact.version} for ${platformArch} in ${OUT}`);
