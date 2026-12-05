/**
 * Whether what build.mjs packaged loads its native libraries: for each app in
 * dist/out, its own program, run as plain Node, loads the hotkey hook, ONNX
 * Runtime, sharp and transformers.js from inside the package. A library left in
 * app.asar, built for another processor or left out fails here instead of on
 * the owner's computer. No window, no network, no Perry. ONNX Runtime ships no
 * Intel Mac library, so that app is checked without it and transformers.js.
 *
 * The Perry an app carries (build.mjs, PERRY_PREBUILT) is then started as the
 * app starts him, on the Node he carries, and checked end to end (scripts/smoke-artifact.mjs: the dashboard,
 * the runner, a page, a terminal) on a port of its own, in a throwaway home.
 * The app for this computer's own processor only: the other Mac one would run
 * under Rosetta, and its Perry is checked on an Intel Mac (prebuilt.yml).
 * Built with PERRY_PREBUILT, an app without him fails.
 *
 *   pnpm --dir pet/installer run smoke     (after run dist)
 */

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "dist", "out");
const SMOKE_ARTIFACT = join(HERE, "..", "..", "scripts", "smoke-artifact.mjs");
const SETUP_STOP = join(HERE, "..", "..", "artifacts", "desktop-setup-stop", "run.mjs");
const MOVE = join(HERE, "..", "..", "artifacts", "desktop-move", "run.mjs");

/** [program, app.asar, folder name] of each unpacked app electron-builder left beside its installers. */
const apps = readdirSync(OUT, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap(({ name }) => {
  const dir = join(OUT, name);
  if (process.platform === "darwin") {
    const contents = join(dir, "Perry.app", "Contents");
    return [[join(contents, "MacOS", "Perry"), join(contents, "Resources", "app.asar"), name]];
  }
  return [[join(dir, process.platform === "win32" ? "Perry.exe" : "perry-desktop"), join(dir, "resources", "app.asar"), name]];
}).filter(([program]) => existsSync(program));
if (!apps.length) throw new Error(`No packaged app in ${OUT}: run build.mjs first.`);

const check = `
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");
const load = createRequire(require("node:path").join(process.env.PERRY_ASAR, "main.js"));
(async () => {
  const loaded = ["uiohook-napi", "sharp"];
  load("uiohook-napi");
  await load("sharp")({ create: { width: 2, height: 2, channels: 3, background: "#000" } }).png().toBuffer();
  if (process.platform !== "darwin" || process.arch !== "x64") {
    load("onnxruntime-node").listSupportedBackends();
    const transformers = await import(pathToFileURL(load.resolve("@huggingface/transformers")).href);
    if (typeof transformers.pipeline !== "function") throw new Error("transformers.js has no pipeline");
    loaded.push("onnxruntime-node", "transformers.js");
  }
  console.log("loaded " + loaded.join(", ") + " on " + process.platform + " " + process.arch);
})().catch((error) => { console.error(error); process.exit(1); });
`;

for (const [program, asar, name] of apps) {
  console.log(program);
  // A Mac app signed so badly that Apple Silicon would refuse it fails here.
  if (process.platform === "darwin") execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", join(program, "..", "..", "..")], { stdio: "inherit" });
  execFileSync(program, ["-e", check], { stdio: "inherit", timeout: 120_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", PERRY_ASAR: asar } });

  const perry = join(dirname(asar), "perry");
  if (!existsSync(join(perry, "perry-artifact.json"))) {
    if (process.env.PERRY_PREBUILT) throw new Error(`${program} carries no Perry, though built with PERRY_PREBUILT.`);
    continue;
  }
  // mac-universal never; mac (Intel) and mac-arm64 on a Mac; one app elsewhere.
  const intelMacApp = process.platform === "darwin" && !name.includes("arm64");
  if (process.platform === "darwin" && intelMacApp !== (process.arch === "x64")) {
    console.log(`  its Perry is checked on a Mac with that processor (prebuilt.yml)`);
    continue;
  }
  // As pet/desktop/release.js runs him: copied out of the app (and out of this checkout, whose packages a Perry
  // missing one of his own would find), on the Node he carries. With PERRY_SMOKE_ENGINE, an engine is installed from
  // Settings too, with no Node on PATH (scripts/smoke-artifact.mjs, --engine).
  // No link in him (scripts/build-artifact.ts): Windows' installer can't pack one, and none may lead out of the app.
  const links = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isSymbolicLink() ? [join(dir, entry.name)] : entry.isDirectory() ? links(join(dir, entry.name)) : []);
  const found = links(perry);
  if (found.length) throw new Error(`${program} carries Perry with links (or junctions) in him: ${found.slice(0, 20).join(", ")}`);
  const copy = mkdtempSync(join(tmpdir(), "perry-carried-"));
  try {
    cpSync(perry, join(copy, "perry"), { recursive: true, verbatimSymlinks: true });
    const own = join(copy, "perry", "node", process.platform === "win32" ? "node.exe" : join("bin", "node"));
    if (!existsSync(own) && process.env.PERRY_PREBUILT) throw new Error(`${program} carries Perry without his Node.`);
    const engine = process.env.PERRY_SMOKE_ENGINE ? ["--engine", process.env.PERRY_SMOKE_ENGINE] : [];
    execFileSync(process.execPath, [SMOKE_ARTIFACT, join(copy, "perry"), "--node", existsSync(own) ? own : program, ...engine], { stdio: "inherit", timeout: 20 * 60_000 });
    // Set up over a Perry that didn't stop, the desktop app's setup never starts this one beside it.
    execFileSync(process.execPath, [SETUP_STOP, join(copy, "perry"), join(process.env.RUNNER_TEMP ?? tmpdir(), "desktop-setup-stop", name)], { stdio: "inherit", timeout: 5 * 60_000 });
    // What the app's setup left before it carried Perry, moved onto this one (systemd stood in for: Linux).
    if (process.platform === "linux") execFileSync(process.execPath, [MOVE, join(copy, "perry"), join(process.env.RUNNER_TEMP ?? tmpdir(), "desktop-move", name)], { stdio: "inherit", timeout: 10 * 60_000 });
  } finally {
    // Windows may still hold a file a moment after Perry's processes are ended (a terminal's ConPTY agent): with the
    // checks passed, a copy left in the temporary folder is only said.
    try { rmSync(copy, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    catch (error) { console.warn(`  left ${copy} in the temporary folder: ${error instanceof Error ? error.message : error}`); }
  }
}
