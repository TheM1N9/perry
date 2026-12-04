/**
 * Whether what build.mjs packaged loads its native libraries: for each app in
 * dist/out, its own program, run as plain Node, loads the hotkey hook, ONNX
 * Runtime, sharp and transformers.js from inside the package. A library left in
 * app.asar, built for another processor or left out fails here instead of on
 * the owner's computer. No window, no network, no Perry. ONNX Runtime ships no
 * Intel Mac library, so that app is checked without it and transformers.js.
 *
 *   pnpm --dir pet/installer run smoke     (after run dist)
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "dist", "out");

/** [program, app.asar] of each unpacked app electron-builder left beside its installers. */
const apps = readdirSync(OUT, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap(({ name }) => {
  const dir = join(OUT, name);
  if (process.platform === "darwin") {
    const contents = join(dir, "Perry.app", "Contents");
    return [[join(contents, "MacOS", "Perry"), join(contents, "Resources", "app.asar")]];
  }
  return [[join(dir, process.platform === "win32" ? "Perry.exe" : "perry-desktop"), join(dir, "resources", "app.asar")]];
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

for (const [program, asar] of apps) {
  console.log(program);
  // A Mac app signed so badly that Apple Silicon would refuse it fails here.
  if (process.platform === "darwin") execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", join(program, "..", "..", "..")], { stdio: "inherit" });
  execFileSync(program, ["-e", check], { stdio: "inherit", timeout: 120_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", PERRY_ASAR: asar } });
}
