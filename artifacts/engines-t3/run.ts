#!/usr/bin/env bun
/**
 * T3 Code's providers as Perry engines, end to end, with no real CLI and no
 * paid model: each is the fake agent (artifacts/engine-acp/fake-agent.ts,
 * --profile <engine>) published the way its CLI really is, from servers of
 * this run's own:
 *
 *   - npm packages (Pi with pi-acp, GitHub Copilot, Factory Droid, Kimi Code,
 *     the Gemini CLI), from a registry Perry is pointed at (PERRY_NPM_REGISTRY);
 *   - the ACP registry's builds (Cursor, Kiro, Muse Code, Devin: archives
 *     with their sha256, and Muse's bare program), from a registry.json of
 *     its own (PERRY_ACP_REGISTRY);
 *   - fx's installer script (PERRY_SCRIPT_FX).
 *
 * A fresh Perry from the production build (`pnpm build` first) on a spare
 * port with a temp PERRY_HOME, and its real runner with a PATH that holds
 * only Node, npm and Bun, so none of the owner's own CLIs is found. For each
 * engine, through the same calls Settings and the chat make: install it from
 * Settings into ~/.perry/engines/<engine>, sign in (its device code, page or
 * key shown), its models and thinking levels, pick a model, a turn streamed
 * (and Kiro's thinking level on the model it starts on),
 * a command approved, a reply stopped, a message steered in, and after the
 * runner restarts, the chat resumed. Then one of them as the default engine,
 * Settings photographed, and result.json written.
 *
 *   pnpm build && bun artifacts/engines-t3/run.ts
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { arch, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FAKE_AGENT, perry, REPO } from "../engine-acp/harness";

const OUT = join(REPO, "artifacts", "engines-t3");
const fixtures = mkdtempSync(join(process.env.PERRY_E2E_DIR ?? tmpdir(), "engines-t3-fixtures-"));
const FAKE_HOME = join(fixtures, "fake-acp");
mkdirSync(FAKE_HOME, { recursive: true });
const bun = process.execPath;
const digest = (file: string, algorithm: string, encoding: "hex" | "base64") => createHash(algorithm).update(readFileSync(file)).digest(encoding);
const tar = (args: string[], cwd: string) => {
  const ran = spawnSync("tar", args, { cwd, encoding: "utf8" });
  if (ran.status !== 0) throw new Error(`tar ${args.join(" ")}: ${ran.stderr}`);
};
/** A command that is the fake agent playing `profile`. */
const program = (profile: string) => `#!/bin/sh\nexec "${bun}" "${FAKE_AGENT}" --profile ${profile} "$@"\n`;

type Engine = {
  kind: "fx" | "kiro" | "muse" | "pi" | "copilot" | "droid" | "kimi" | "devin" | "gemini" | "cursor";
  label: string;
  /** How Settings signs it in: the way picked, and what it shows the owner. */
  method?: string;
  shows: "deviceCode" | "browser" | "credentials";
  /** Where its command lands in Perry's folder. */
  bin: string;
};
const ENGINES: Engine[] = [
  { kind: "fx", label: "fx", method: "vercel", shows: "deviceCode", bin: "bin/fx" },
  { kind: "kiro", label: "Kiro", method: "builder-id", shows: "deviceCode", bin: "bin/kiro-cli" },
  { kind: "muse", label: "Muse Code", shows: "browser", bin: "bin/muse" },
  { kind: "pi", label: "Pi", method: "openai-codex", shows: "browser", bin: "node_modules/.bin/pi" },
  { kind: "copilot", label: "GitHub Copilot", shows: "deviceCode", bin: "node_modules/.bin/copilot" },
  { kind: "droid", label: "Factory Droid", shows: "deviceCode", bin: "node_modules/.bin/droid" },
  { kind: "kimi", label: "Kimi Code", shows: "deviceCode", bin: "node_modules/.bin/kimi" },
  { kind: "devin", label: "Devin", shows: "browser", bin: "bin/devin" },
  { kind: "gemini", label: "Gemini CLI", method: "gemini-api-key", shows: "credentials", bin: "node_modules/.bin/gemini" },
  { kind: "cursor", label: "Cursor", shows: "browser", bin: "bin/cursor-agent" },
];
const MODELS: Record<Engine["kind"], string[]> = {
  fx: ["fx-fake-default", "fx-fake-deep"], kiro: ["kiro-fake-auto", "kiro-fake-sonnet"], muse: ["muse-fake-1", "muse-fake-2"], pi: ["pi-fake-codex", "pi-fake-copilot"],
  copilot: ["copilot-fake-gpt", "copilot-fake-claude"], droid: ["droid-fake-1", "droid-fake-2"], kimi: ["kimi-fake-k3", "kimi-fake-k3-turbo"], devin: ["devin-fake-1", "devin-fake-2"],
  gemini: ["gemini-cli-fake-pro", "gemini-cli-fake-flash"], cursor: ["cursor-fake-auto", "cursor-fake-sonnet"],
};

// --- What the engines are published as -------------------------------------------------------------

const FILES_DIR = join(fixtures, "files");
mkdirSync(FILES_DIR, { recursive: true });
let FILES = "";
/** npm packages: name → its bin and the profile it plays. */
const NPM: Record<string, { bin: string; profile: string }> = {
  "@earendil-works/pi-coding-agent": { bin: "pi", profile: "pi" },
  "pi-acp": { bin: "pi-acp", profile: "pi" },
  "@github/copilot": { bin: "copilot", profile: "copilot" },
  droid: { bin: "droid", profile: "droid" },
  "@moonshot-ai/kimi-code": { bin: "kimi", profile: "kimi" },
  "@google/gemini-cli": { bin: "gemini", profile: "gemini" },
};
const tgzOf = (name: string) => `${name.replace(/[@/]/g, "_")}.tgz`;
for (const [name, { bin, profile }] of Object.entries(NPM)) {
  const dir = join(fixtures, "npm", tgzOf(name), "package");
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", bin: { [bin]: `bin/${bin}` } }));
  writeFileSync(join(dir, "bin", bin), program(profile));
  chmodSync(join(dir, "bin", bin), 0o755);
  tar(["-czf", join(FILES_DIR, tgzOf(name)), "-C", dirname(dir), "package"], fixtures);
}
/** The ACP registry's builds for this computer. */
const target = `${process.platform === "win32" ? "windows" : process.platform}-${arch() === "arm64" ? "aarch64" : "x86_64"}`;
const ARCHIVES: Record<string, { id: string; cmd: string; profile: string; raw?: boolean }> = {
  cursor: { id: "cursor", cmd: "./dist-package/cursor-agent", profile: "cursor" },
  kiro: { id: "kiro", cmd: "./kirocli/bin/kiro-cli", profile: "kiro" },
  devin: { id: "devin", cmd: "./bin/devin", profile: "devin" },
  muse: { id: "muse-code", cmd: "./muse", profile: "muse", raw: true },
};
for (const [kind, build] of Object.entries(ARCHIVES)) {
  const dir = join(fixtures, "builds", kind);
  const file = join(dir, build.cmd);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, program(build.profile));
  chmodSync(file, 0o755);
  if (build.raw) writeFileSync(join(FILES_DIR, `${kind}-build`), readFileSync(file));
  else tar(["-czf", join(FILES_DIR, `${kind}.tar.gz`), "-C", dir, "."], dir);
}
// fx's installer: puts `fx` where FX_INSTALL_DIR says.
writeFileSync(join(FILES_DIR, "fx-setup.sh"), `#!/bin/bash\nset -e\nmkdir -p "$FX_INSTALL_DIR"\ncat > "$FX_INSTALL_DIR/fx" <<'EOF'\n${program("fx")}EOF\nchmod +x "$FX_INSTALL_DIR/fx"\necho "fx installed to $FX_INSTALL_DIR"\n`);

const served: string[] = [];
const server = createServer((request, response) => {
  const path = decodeURIComponent((request.url ?? "/").split("?")[0]);
  served.push(path);
  const send = (status: number, body: string | Buffer, type = "application/json") => { response.writeHead(status, { "content-type": type }); response.end(body); };
  if (path === "/acp/registry.json") {
    const agents = Object.entries(ARCHIVES).map(([kind, build]) => {
      const file = join(FILES_DIR, build.raw ? `${kind}-build` : `${kind}.tar.gz`);
      return { id: build.id, version: "9.9.9", distribution: { binary: { [target]: { archive: `${FILES}/files/${build.raw ? `${kind}-build?file=muse` : `${kind}.tar.gz`}`, cmd: build.cmd, sha256: digest(file, "sha256", "hex") } } } };
    });
    return send(200, JSON.stringify({ version: "1.0.0", agents, extensions: [] }));
  }
  if (path.startsWith("/files/")) {
    const file = join(FILES_DIR, path.slice("/files/".length));
    return existsSync(file) ? send(200, readFileSync(file), "application/octet-stream") : send(404, "not found", "text/plain");
  }
  if (path.startsWith("/registry/")) {
    const wanted = path.slice("/registry/".length);
    const name = Object.keys(NPM).find((item) => wanted === item || wanted === `${item}/latest`);
    if (!name) return send(404, JSON.stringify({ error: "not found" }));
    const tgz = join(FILES_DIR, tgzOf(name));
    const version = { name, version: "1.0.0", bin: { [NPM[name].bin]: `bin/${NPM[name].bin}` }, dist: { tarball: `${FILES}/files/${tgzOf(name)}`, integrity: `sha512-${digest(tgz, "sha512", "base64")}`, shasum: digest(tgz, "sha1", "hex") } };
    return send(200, JSON.stringify(wanted.endsWith("/latest") ? version : { name, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": version } }));
  }
  send(404, "not found", "text/plain");
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
FILES = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

// Node, npm and Bun, and the system's own folders (sh, tar, curl): no CLI the owner installed is found.
// A machine with an engine's CLI in /usr/bin fails the "offered to install" step.
const shims = join(fixtures, "path");
mkdirSync(shims, { recursive: true });
const which = (name: string) => spawnSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
for (const name of ["node", "npm"]) symlinkSync(which(name), join(shims, name));
symlinkSync(bun, join(shims, "bun"));
const PATH = [shims, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");

const app = await perry({
  name: "engines-t3", outDir: OUT, engine: null,
  runnerEnv: (home) => ({
    PATH, HOME: join(home, "owner"), CODEX_HOME: join(home, "no-codex"),
    PERRY_NPM_REGISTRY: `${FILES}/registry`, PERRY_ACP_REGISTRY: `${FILES}/acp/registry.json`, PERRY_SCRIPT_FX: `${FILES}/files/fx-setup.sh`,
    FAKE_ACP_HOME: FAKE_HOME, FAKE_ACP_LOGIN_MS: "2500", PI_CODING_AGENT_DIR: join(FAKE_HOME, "pi-agent"),
    // Keys that would sign an engine in without its sign-in: none of this computer's.
    ...Object.fromEntries(["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "XAI_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY", "DEEPSEEK_API_KEY",
      "COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN", "FACTORY_API_KEY", "KIRO_API_KEY"].map((name) => [name, ""])),
  }),
});
const { KEY, check, call, until, rows, exchange, getChat, lastReply, messagesOf } = app;
const log = () => app.fakeLog(FAKE_HOME);
type View = Awaited<ReturnType<typeof app.computers>>[number]["engines"][number] & { installable?: boolean; methods?: Array<{ id: string; label: string }> };
const engineOf = async (kind: string) => (await app.computers())[0]?.engines.find((engine) => engine.kind === kind) as View | undefined;
const modelsOf = (kind: string) => (rows("runners")[0]?.engines as Array<{ kind: string; models: Array<{ id: string; efforts?: string[] }> }> | undefined)?.find((engine) => engine.kind === kind)?.models ?? [];
/** A failed step keeps what its engine's agent and the runner last did, to say why. */
const why = (name: string) => {
  const kind = name.split(":")[0];
  return { agent: log().filter((entry) => entry.profile === kind).slice(-10).map((entry) => JSON.stringify(entry).slice(0, 300)), runner: app.logs.runner.split("\n").filter(Boolean).slice(-12) };
};
const step = async (name: string, run: () => Promise<unknown>) => {
  // A step passes only on what it saw (true, or what it found): false, undefined or nothing found fails it.
  try { const note = await run(); check(name, Boolean(note), note ? note : why(name)); }
  catch (error) { check(name, false, { error: String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500), ...why(name) }); }
};
const chats: Partial<Record<Engine["kind"], string>> = {};

try {
  mkdirSync(join(app.home, "owner"), { recursive: true });
  app.start("server");
  await until(async () => (await fetch(`${app.BASE}/api/backend/http/health`)).ok, "Perry's server", 120);
  let runner = app.start("runner");
  await until(async () => (await app.computers())[0]?.online === true && Boolean(await engineOf("fx")), "the runner and its engines", 120);
  const runnerId = (await app.computers())[0].id;
  await call("dashboard:setKey", { key: KEY, name: "GEMINI_API_KEY", value: "fake-gemini-key-0123" });

  for (const engine of ENGINES) {
    const { kind } = engine;
    await step(`${kind}: offered to install, not installed`, async () => {
      const view = await engineOf(kind);
      return Boolean(view && !view.installed && view.installable) && { message: view!.message };
    });
    await step(`${kind}: installed from Settings into Perry's folder`, async () => {
      await call("engineUpdates:install", { key: KEY, runnerId, engine: kind });
      await until(async () => Boolean((await engineOf(kind))?.installed), `${kind} installed`, 240);
      const file = join(app.home, "engines", kind, engine.bin);
      return existsSync(file) && { version: (await engineOf(kind))?.version, at: `~/.perry/engines/${kind}/${engine.bin}` };
    });
    await step(`${kind}: signed in from Settings`, async () => {
      const methods = (await engineOf(kind))?.methods?.map((method) => method.id);
      await call("engines:requestAuth", { key: KEY, runnerId, engine: kind, kind: "login", ...(engine.method ? { method: engine.method } : {}) });
      let shown: Record<string, string> | undefined;
      let last: View | undefined;
      let failed: string | undefined;
      await until(async () => {
        const view = last = await engineOf(kind);
        shown ??= view?.request?.interaction;
        // until() takes a throw for "not yet": the failure is kept, and the wait ends.
        if (view?.request?.status === "error") failed = `sign-in failed: ${JSON.stringify(view.request)}`;
        return Boolean(view?.signedIn || failed);
      }, `${kind} signed in`, 120).catch((error) => {
        // What it was showing, and what the agent last did, to say why.
        throw new Error(`${error instanceof Error ? error.message : error}: ${JSON.stringify({ last, agent: log().filter((entry) => entry.profile === kind).slice(-8) }).slice(0, 1200)}`);
      });
      if (failed) throw new Error(failed);
      return shown?.type === engine.shows && { shown, methods, account: (await engineOf(kind))?.auth };
    });
    await step(`${kind}: its models and thinking levels for the picker`, async () => {
      await until(() => MODELS[kind].every((id) => modelsOf(kind).some((model) => model.id === id)), `${kind}'s models`, 60);
      return { models: modelsOf(kind) };
    });
    const chat = await call<string>("dashboard:createChat", { key: KEY });
    chats[kind] = chat;
    await call("dashboard:setChatModel", { key: KEY, id: chat, engine: kind, model: MODELS[kind][1] });
    await call("dashboard:setChatAccess", { key: KEY, id: chat, access: "supervised" });
    await step(`${kind}: a turn on the model picked, streamed`, async () => {
      const turn = await exchange(chat, `hello from the ${kind} run`, 120);
      const prompt = log().filter((entry) => entry.profile === kind && entry.prompt === `hello from the ${kind} run`).at(-1);
      return turn.reply.includes(`Fake ${kind} reply`) && turn.streamed.length > 1 && prompt?.model === MODELS[kind][1] && { streamedSnapshots: turn.streamed.length, model: prompt.model, mode: prompt.mode };
    });
    if (kind === "kiro") await step("kiro: a thinking level on the model it starts on", async () => {
      // Kiro offers its thinking level only once a model is set: the model goes out even when it is the session's own.
      const other = await call<string>("dashboard:createChat", { key: KEY });
      await call("dashboard:setChatModel", { key: KEY, id: other, engine: kind, model: MODELS[kind][0] });
      await call("dashboard:setChatEffort", { key: KEY, id: other, effort: "high" });
      await exchange(other, "hello from kiro at a thinking level", 120);
      const prompt = log().filter((entry) => entry.profile === kind && entry.prompt === "hello from kiro at a thinking level").at(-1);
      return prompt?.model === MODELS[kind][0] && prompt.effort === "high" && { model: prompt.model, effort: prompt.effort };
    });
    await step(`${kind}: Perry's tools reach it`, async () => {
      // Pi and Cursor read them from their own settings, through the bridge that reads the running turn from a file.
      const turn = await exchange(chat, `TOOL remember {"text":"The ${kind} engine reaches Perry's tools.","kind":"daily"}`, 120);
      const called = log().filter((entry) => entry.profile === kind && entry.mcp && entry.tool === "remember").at(-1);
      return /ok over (HTTP|stdio)/.test(turn.reply) && { over: called?.mcp, reply: turn.reply.slice(0, 100) };
    });
    await step(`${kind}: a command waits for approval, approved`, async () => {
      await call("dashboard:sendChat", { key: KEY, id: chat, text: `RUN echo approved-${kind}` });
      let approval: { id: string } | undefined;
      await until(async () => Boolean(approval = (await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY })).find((row) => row.chat?.id === chat)), `${kind}'s approval`, 90);
      await call("approvals:decide", { key: KEY, id: approval!.id, approved: true });
      await until(async () => !(await getChat(chat)).isRunning && (await lastReply(chat)).includes(`echo approved-${kind}`), `${kind}'s approved command`, 90);
      const asked = log().filter((entry) => entry.profile === kind && entry.permission && String(entry.command ?? "").includes(`approved-${kind}`)).at(-1);
      // Devin's plan_bypass is never the answer.
      return asked?.outcome?.outcome === "selected" && asked.outcome.optionId !== "plan_bypass" && { answered: asked.outcome.optionId, asked: asked.permission };
    });
    await step(`${kind}: a reply stopped`, async () => {
      await call("dashboard:sendChat", { key: KEY, id: chat, text: "SLOW" });
      await until(async () => Boolean((await getChat(chat)).streaming?.includes("step 3")), `${kind} streaming`, 60);
      await call("dashboard:stopChat", { key: KEY, id: chat });
      await until(async () => !(await getChat(chat)).isRunning, `${kind} stopped`, 60);
      const finished = log().filter((entry) => entry.profile === kind && entry.finished === "SLOW").at(-1);
      return finished?.stopReason === "cancelled" && log().some((entry) => entry.profile === kind && entry.method === "session/cancel") && { reply: (await lastReply(chat)).slice(0, 80) };
    });
    await step(`${kind}: a message sent mid-reply reaches it`, async () => {
      await call("dashboard:sendChat", { key: KEY, id: chat, text: "SLOW" });
      await until(async () => Boolean((await getChat(chat)).streaming?.includes("step 2")), `${kind} streaming again`, 60);
      await call("dashboard:sendChat", { key: KEY, id: chat, text: `STEERED-${kind}` });
      await until(async () => !(await getChat(chat)).isRunning && (await messagesOf(chat)).some((message) => message.role === "assistant" && message.text.includes(`STEERED-${kind}`)), `${kind}'s steered message answered`, 120);
      const how = log().find((entry) => entry.profile === kind && (entry.steer || entry.steeredIn === `STEERED-${kind}`)) ? "joined the running reply" : "answered next";
      return { how };
    });
  }

  await step("restart: the runner comes back with every engine still installed and signed in", async () => {
    app.stop(runner);
    await until(() => runner.exitCode !== null || runner.signalCode !== null, "the runner to stop", 30);
    runner = app.start("runner");
    await until(async () => {
      const views = await Promise.all(ENGINES.map((engine) => engineOf(engine.kind)));
      return views.every((view) => view?.installed && view.signedIn);
    }, "every engine back", 180);
    return true;
  });
  for (const engine of ENGINES) {
    const chat = chats[engine.kind];
    if (!chat) continue;
    await step(`${engine.kind}: the chat carries on after the restart`, async () => {
      const turn = await exchange(chat, "RECALL", 120);
      // Resumed or loaded, the agent remembers; one that cannot (Kiro) is given the chat so far.
      const given = log().filter((entry) => entry.profile === engine.kind && entry.prompt === "RECALL").at(-1);
      const remembered = turn.reply.includes(`hello from the ${engine.kind} run`);
      const told = String(given?.context ?? "").includes(`hello from the ${engine.kind} run`);
      const how = log().filter((entry) => entry.profile === engine.kind && ["session/resume", "session/load"].includes(entry.method)).at(-1)?.method ?? (told ? "history given" : "none");
      return (remembered || told) && { how, reply: turn.reply.slice(0, 120) };
    });
  }

  await step("one of them as Perry's default engine", async () => {
    await call("dashboard:setDefaultEngine", { key: KEY, engine: "fx" });
    const chat = await call<string>("dashboard:createChat", { key: KEY });
    const turn = await exchange(chat, "hello on the default engine", 120);
    const prompt = log().filter((entry) => entry.prompt === "hello on the default engine").at(-1);
    return prompt?.profile === "fx" && turn.reply.includes("Fake fx reply") && { engine: (await getChat(chat)).engine };
  });

  await step("Settings → Engines lists them, data-driven", async () => {
    await app.openBrowser();
    const text = await app.settingsText();
    await app.shot("settings-engines.png");
    const missing = ENGINES.filter((engine) => !text.includes(engine.label)).map((engine) => engine.label);
    // No terminal commands for the owner to type.
    const terminal = ["npm install", "curl ", "run `", "pnpm "].filter((word) => text.includes(word));
    return !missing.length && !terminal.length && { missing, terminal };
  });

  await step("fx: signed out from Settings", async () => {
    await call("engines:requestAuth", { key: KEY, runnerId: (await app.computers())[0].id, engine: "fx", kind: "logout" });
    await until(async () => (await engineOf("fx"))?.signedIn === false, "fx signed out", 60);
    return true;
  });
} catch (error) {
  check("run finished", false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 2000));
} finally {
  server.close();
}
const passed = await app.finish({ engines: ENGINES.map((engine) => engine.kind), served: [...new Set(served)].sort() });
try { rmSync(fixtures, { recursive: true, force: true }); } catch { /* temp */ }
process.exit(passed ? 0 : 1);
