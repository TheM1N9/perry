/**
 * Engine updates from Settings, across the ways an engine is installed, against a registry of our own: two releases
 * of a stand-in `@openai/codex` (a script that says its version), served on loopback, so nothing is downloaded and no
 * real CLI is needed. Each layout gets a fresh runner whose PATH finds that layout's CLI, an update asked for as
 * Settings does (engineUpdates:request), and its outcome read as Settings does (engines:list). See README.md and
 * failure-cases.md.
 *   bun artifacts/engine-updates/run.ts <outDir>
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { perry, REPO } from "../engine-acp/harness";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "engine-updates"));
mkdirSync(OUT, { recursive: true });
const world = mkdtempSync(join(tmpdir(), "engine-updates-"));
const PKG = "@openai/codex";
const VERSIONS = ["1.0.0", "1.1.0"];

// The stand-in's tarballs, as npm packs them (a package/ folder).
const tarballs = new Map<string, Buffer>();
for (const version of VERSIONS) {
  const dir = join(world, "pack", version, "package");
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: PKG, version, bin: { codex: "bin/codex.js" } }));
  writeFileSync(join(dir, "bin", "codex.js"), `#!/usr/bin/env node\nif (process.argv.includes("--version")) { console.log("codex-cli ${version}"); process.exit(0); }\nprocess.exit(1);\n`);
  chmodSync(join(dir, "bin", "codex.js"), 0o755);
  const file = join(world, "pack", `${version}.tgz`);
  const packed = spawnSync("tar", ["-czf", file, "-C", dirname(dir), "package"]);
  if (packed.status !== 0) throw new Error(`tar: ${packed.stderr}`);
  tarballs.set(version, readFileSync(file));
}
// The registry: the package's document, its latest release (runner/versions.ts, newest), and the tarballs.
const registry = createServer((request, response) => {
  const url = decodeURIComponent(request.url ?? "");
  const base = `http://127.0.0.1:${(registry.address() as { port: number }).port}`;
  const tarball = /\/-\/codex-([\d.]+)\.tgz$/.exec(url);
  if (tarball && tarballs.has(tarball[1])) { response.setHeader("content-type", "application/octet-stream"); return response.end(tarballs.get(tarball[1])); }
  const latest = VERSIONS.at(-1)!;
  if (url === `/${PKG}/latest`) { response.setHeader("content-type", "application/json"); return response.end(JSON.stringify({ name: PKG, version: latest })); }
  if (url === `/${PKG}`) {
    response.setHeader("content-type", "application/json");
    return response.end(JSON.stringify({
      name: PKG, "dist-tags": { latest },
      versions: Object.fromEntries(VERSIONS.map((version) => [version, {
        name: PKG, version, bin: { codex: "bin/codex.js" },
        dist: {
          tarball: `${base}/${PKG}/-/codex-${version}.tgz`,
          shasum: createHash("sha1").update(tarballs.get(version)!).digest("hex"),
          integrity: `sha512-${createHash("sha512").update(tarballs.get(version)!).digest("base64")}`,
        },
      }])),
    }));
  }
  response.statusCode = 404; response.end("{}");
}).listen(0, "127.0.0.1");
await new Promise((done) => registry.once("listening", done));
const REGISTRY = `http://127.0.0.1:${(registry.address() as { port: number }).port}`;
/** npm against the registry above, which this process serves: so never spawnSync, which would block it from answering. */
const npm = (args: string[]) => new Promise<{ status: number | null; output: string }>((done) => {
  const child = spawn("npm", [...args, "--registry", REGISTRY, "--no-audit", "--no-fund", "--loglevel=error"], { env: { ...process.env, npm_config_update_notifier: "false" }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  child.on("error", (error) => done({ status: null, output: error.message }));
  child.on("close", (status) => done({ status, output }));
});

/**
 * The runner's PATH for the layout being checked: a folder of links to node and npm alone, since node's own folder can
 * hold a real Codex (a global npm install puts it beside node), then the system's tools.
 */
const tools = join(world, "tools");
mkdirSync(tools, { recursive: true });
for (const name of ["node", "npm"]) {
  const found = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
  if (!found) throw new Error(`${name} is not on PATH`);
  symlinkSync(realpathSync(found), join(tools, name));
}
let first = "";
const home = join(world, "home"); mkdirSync(home, { recursive: true });
const app = await perry({
  name: "engine-updates", outDir: OUT, engine: null, host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: [first, tools, "/usr/bin", "/bin"].filter(Boolean).join(delimiter), HOME: home, NO_COLOR: "1",
    PERRY_NPM_REGISTRY: REGISTRY, npm_config_registry: REGISTRY, npm_config_update_notifier: "false",
  }),
  env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "" },
});
const { BASE, KEY, check, until, notes } = app;
const call = app.call as <T = any>(path: string, args?: Record<string, unknown>) => Promise<T>;
const codex = async () => ((await call<any[]>("engines:list", { key: KEY })).find((computer) => computer.online)?.engines ?? []).find((engine: any) => engine.kind === "codex");
const step = async (name: string, run: () => Promise<unknown>) => {
  try { check(name, true, await run()); } catch (error) { check(name, false, String(error instanceof Error ? error.message : error).slice(0, 1500)); }
};

/** One layout: a fresh runner that finds the CLI there, then an update asked for as Settings does. */
async function layout(name: string, path: string, expect: (row: any, after: any) => unknown) {
  first = path;
  const runner: ChildProcess = app.start("runner");
  try {
    await until(async () => (await codex())?.version === "1.0.0", `${name}: Codex 1.0.0 found`, 120);
    await until(async () => (await codex())?.update?.latest === "1.1.0", `${name}: 1.1.0 seen in the registry`, 120);
    const computer = (await app.computers()).find((item) => item.online)!;
    const before = await codex();
    await call("engineUpdates:request", { key: KEY, runnerId: computer.id, engine: "codex" });
    await until(async () => ["done", "error", "elevate"].includes((await codex())?.updating?.status), `${name}: the update to end`, 300);
    const after = await codex();
    notes[`${name}: command`] = after.updating.command;
    return expect(after.updating, { before, after });
  } finally {
    app.stop(runner);
    await until(() => runner.exitCode !== null || runner.signalCode !== null, `${name}: the runner to stop`, 30);
  }
}

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);

  // 1, 4, 5: npm's global layout in a prefix that isn't npm's own, as `perry setup` left ~/.perry/npm.
  const prefix = join(world, "setup-npm");
  { const ran = await npm(["install", "-g", "--prefix", prefix, `${PKG}@1.0.0`]); if (ran.status !== 0) throw new Error(`installing 1.0.0 failed: ${ran.output}`); }
  await step("1 an engine npm put in another prefix is updated there", () => layout("setup prefix", join(prefix, "bin"), (row, { after }) => {
    if (row.status !== "done" || after.version !== "1.1.0") throw new Error(JSON.stringify({ row, version: after.version }));
    if (!row.command.includes(`--prefix "${prefix}"`)) throw new Error(`command: ${row.command}`);
    return { command: row.command, to: after.version };
  }));

  // 2: Perry's own folder for it.
  const own = join(app.home, "engines", "codex");
  { const ran = await npm(["install", "--prefix", own, `${PKG}@1.0.0`]); if (ran.status !== 0) throw new Error(`installing into Perry's folder failed: ${ran.output}`); }
  rmSync(prefix, { recursive: true, force: true });
  await step("2 an engine in Perry's own folder is updated there", () => layout("Perry's folder", "", (row, { after }) => {
    if (row.status !== "done" || after.version !== "1.1.0" || !row.command.includes(own)) throw new Error(JSON.stringify({ row, version: after.version }));
    return { command: row.command, to: after.version };
  }));
  rmSync(own, { recursive: true, force: true });

  // 3: a prefix whose bin folder this user can't write: the administrator step, and nothing run.
  if (process.getuid?.() === 0) check("3 an admin-only folder gets the administrator step", true, "skipped: running as root, every folder is writable");
  else {
    const locked = join(world, "locked");
    { const ran = await npm(["install", "-g", "--prefix", locked, `${PKG}@1.0.0`]); if (ran.status !== 0) throw new Error(`installing 1.0.0 failed: ${ran.output}`); }
    chmodSync(join(locked, "bin"), 0o555);
    await step("3 an admin-only folder gets the administrator step", () => layout("admin-only", join(locked, "bin"), (row, { after }) => {
      if (row.status !== "elevate" || !row.command.startsWith("sudo ") || !row.command.includes(`--prefix "${locked}"`) || after.version !== "1.0.0") throw new Error(JSON.stringify({ row, version: after.version }));
      return { command: row.command };
    }));
    chmodSync(join(locked, "bin"), 0o755);
  }
} catch (error) {
  check("run", false, String(error instanceof Error ? error.stack : error));
} finally {
  registry.close();
  const passed = await app.finish();
  // 6: what the layouts left.
  rmSync(world, { recursive: true, force: true });
  process.exit(passed ? 0 : 1);
}
