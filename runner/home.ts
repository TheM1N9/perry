import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { keepHomePrivate } from "../pet/private.js";

/**
 * Assistant's home on this machine, the way Claude Code has ~/.claude and
 * Codex has ~/.codex. Created on setup and whenever the runner starts, and
 * shared by the runner and the dashboard's local media server, so a file
 * anywhere in here can be shown in chat and served from where it is.
 *
 *   runner.json     how this machine's runner connects
 *   codex-results/  finished Codex turns not yet delivered
 *   codex-instructions/  what each Codex thread was last told to follow (instructions.ts)
 *   acp-instructions/  the same for each ACP engine's session, and how full its context was; the newest are kept
 *   uploads/        files the owner attached in chat
 *   files/          the agent's own folder for what it makes, organised as it sees fit
 *   steps/          small pictures of Perry's browser for the chat's steps; the newest are kept
 *   skills/         the agent's skills, one folder each with a SKILL.md, found by Codex
 *   logs/           the runner's output when it runs as a background service
 *   claude-models.json  the models Claude Code last said this account has
 *   engine-versions.json  the newest release of each engine's CLI, as last looked up
 *   update-request.json  an update the dashboard asked for, for `perry run` to do
 *   update-result.json   how the last one went, for the dashboard to show
 *   default-engine.json  the default engine `perry setup` chose while Perry was not running, for its server to take when it starts
 *   runtime/        Node.js, Bun and pnpm, when an earlier desktop app set Perry up (pet/desktop/runtime.js); and
 *     versions/     the releases of Perry, from the perry command's install (install.sh, install.ps1), the desktop app, or an update, and
 *     current       a link to the one it runs (RELEASES)
 *   app/            Perry's own files, when an earlier desktop app set him up
 *   settings.env    Perry's settings when he runs prebuilt (the release archive or the desktop app); a checkout keeps
 *                   them in its .env.local (envFile)
 *   phone-app/      the iPhone app's updates a checkout got from the nightly, one folder a commit (server/phone-app.ts)
 *   engines/        engines' CLIs Perry installed from Settings, one npm folder each (versions.ts, installPlan)
 *
 * PERRY_HOME moves the whole thing. On macOS and Linux only this user can open it (pet/private.js).
 */
export const HOME = process.env.PERRY_HOME ?? join(homedir(), ".perry");

export const PATHS = {
  runnerConfig: join(HOME, "runner.json"),
  codexResults: join(HOME, "codex-results"),
  codexInstructions: join(HOME, "codex-instructions"),
  acpInstructions: join(HOME, "acp-instructions"),
  uploads: join(HOME, "uploads"),
  files: join(HOME, "files"),
  steps: join(HOME, "steps"),
  /** An empty folder a chat with someone else runs in: nothing of the owner's is in it. */
  guest: join(HOME, "guest"),
  skills: join(HOME, "skills"),
  logs: join(HOME, "logs"),
  claudeModels: join(HOME, "claude-models.json"),
  /** The apps Composio can connect, as last read (convex/composio.ts). Public names and logos, nothing of the owner's. */
  connectorCatalog: join(HOME, "connector-catalog.json"),
  engineVersions: join(HOME, "engine-versions.json"),
  updateRequest: join(HOME, "update-request.json"),
  updateResult: join(HOME, "update-result.json"),
  /** The dashboard asking `perry run` to start it again, on where .env.local now says to listen (convex/network.ts). */
  restartRequest: join(HOME, "restart-request.json"),
  /** The owner stopped or quit Perry, and he isn't to come back by himself (scripts/perry.ts, stoppedBy). */
  stopped: join(HOME, "service", "stopped"),
  /** The PID of the update that has Perry stopped, and starts him itself. */
  updating: join(HOME, "service", "updating"),
  /** What `perry run` says of itself. */
  status: join(HOME, "service", "status.json"),
  engineChoice: join(HOME, "default-engine.json"),
  runtime: join(HOME, "runtime"),
  engines: join(HOME, "engines"),
  phoneApp: join(HOME, "phone-app"),
};

/**
 * Perry's own files, wherever they are: a checkout, whose scripts Bun runs as TypeScript, or the prebuilt artifact
 * (scripts/build-artifact.ts), laid out the same way with each script bundled beside it as .mjs for Node. In a
 * bundle every module's import.meta.url is the bundle's, so a path is found from Perry's root, never relative to
 * the file asking.
 */
export function perryRoot(): string {
  // runner/home.ts in a checkout, runner/index.mjs or scripts/<name>.mjs in the artifact: one folder below the root.
  // The dashboard's server, compiled by Next, runs from Perry's root, so asks with process.cwd() instead.
  return dirname(dirname(fileURLToPath(import.meta.url)));
}

/** `<folder>/<name>`: the bundled .mjs where the artifact has it, else the checkout's .ts. */
export function perryFile(folder: "runner" | "scripts", name: string, root = perryRoot()): string {
  // Perry's own folder, not the dashboard's sources: nothing here belongs in the server build's file trace.
  const bundled = join(/*turbopackIgnore: true*/ root, folder, `${name}.mjs`);
  return existsSync(/*turbopackIgnore: true*/ bundled) ? bundled : join(/*turbopackIgnore: true*/ root, folder, `${name}.ts`);
}

/**
 * What a program started with process.execPath needs to run as Node: on the desktop app's Electron, ELECTRON_RUN_AS_NODE,
 * which an engine does not pass on to the MCP servers it starts.
 */
export const asNode = (): Record<string, string> => (process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {});

/** The releases install.sh and install.ps1 put in Perry's home, one folder a version, and the link to the one in use. */
export const RELEASES = { versions: join(HOME, "runtime", "versions"), current: join(HOME, "runtime", "current") };

/**
 * `path` inside an installed release, by the link to the release in use rather than its version's own folder, so what
 * keeps it (the perry command's launcher, the background service) moves on when a newer release is installed. Any
 * other path, a checkout's among them, is returned as it is.
 */
export function steady(path: string): string {
  // Node hands over its own paths with links resolved: Perry's home may be under one.
  let versions = RELEASES.versions;
  try { versions = realpathSync(versions); } catch { /* not there: no release to be in */ }
  const inside = relative(versions, path);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return path;
  return join(RELEASES.current, ...inside.split(/[\\/]/).slice(1));
}

/** Whether Perry runs prebuilt: the artifact's dashboard is its standalone server.js, with nothing to build. */
export const isPrebuilt = (root = perryRoot()) => existsSync(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ root, "server.js"));

/**
 * Perry's settings file (DASHBOARD_KEY, PERRY_HOST, the Telegram bot): PERRY_ENV_FILE when set, which a prebuilt
 * Perry sets to settings.env in his home, else .env.local in the folder he runs from, a checkout.
 */
export const envFile = () => process.env.PERRY_ENV_FILE || join(process.cwd(), ".env.local");

/** The folders of an earlier desktop app's tools for Perry (pet/desktop/runtime.js, binDirs), whether there or not. */
export function runtimeBins(platform: NodeJS.Platform = process.platform): string[] {
  return [join(/*turbopackIgnore: true*/ PATHS.runtime, "node", platform === "win32" ? "" : "bin"), join(/*turbopackIgnore: true*/ PATHS.runtime, "bun", "bin"), join(/*turbopackIgnore: true*/ PATHS.runtime, "pnpm")];
}

/** Where Perry installs an engine's CLI himself, and the folder its programs land in. */
export const engineDir = (kind: string) => join(PATHS.engines, kind);
export const engineBin = (kind: string) => join(engineDir(kind), "node_modules", ".bin");
/** Where an engine downloaded from the ACP registry, or put there by its maker's installer, keeps its command. */
export const engineOwnBin = (kind: string) => join(engineDir(kind), "bin");

/** The folders of the engines Perry installed himself, those that are there. */
export function engineBins(): string[] {
  try {
    return readdirSync(PATHS.engines).flatMap((kind) => [engineBin(kind), engineOwnBin(kind)]).filter((dir) => existsSync(dir));
  } catch {
    // None installed yet.
    return [];
  }
}

export function ensureHome() {
  for (const dir of [HOME, PATHS.codexResults, PATHS.uploads, PATHS.files, PATHS.skills]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  keepHomePrivate(HOME);
  return PATHS;
}

/** How this machine's runner connects. Written by Perry's server, the runner and `pnpm run connect`. */
export type RunnerConfig = { url?: string; token?: string; dir?: string; name?: string; auto?: boolean };

export function readRunnerConfig(): RunnerConfig {
  // Perry's home, not the project: nothing here belongs in the server build's file trace.
  if (!existsSync(/*turbopackIgnore: true*/ PATHS.runnerConfig)) return {};
  try {
    return JSON.parse(readFileSync(/*turbopackIgnore: true*/ PATHS.runnerConfig, "utf8"));
  } catch {
    return {};
  }
}

export function writeRunnerConfig(config: RunnerConfig) {
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  writeFileSync(PATHS.runnerConfig, JSON.stringify(config, null, 2), { encoding: "utf8", mode: 0o600 });
}

/**
 * Noted before the owner stops Perry: whatever would start him again (the service manager, an update, the app) sees it.
 * Returns what puts it back as it was, for a stop that failed. One who was quit stays so: a stop after it adds nothing.
 * A stop or Quit noted since is theirs, and is left: only this note is taken back.
 */
export function noteStopped(how: "stop" | "quit"): () => void {
  const read = () => { try { return readFileSync(PATHS.stopped, "utf8"); } catch { return null; } };
  const before = read();
  if (how === "stop" && before?.split("\n")[1] === "quit") return () => {};
  mkdirSync(dirname(PATHS.stopped), { recursive: true, mode: 0o700 });
  // Readers look at the first two lines only; the third tells this note from a later one by the same process.
  const mine = `${process.pid}\n${how}\n${randomUUID()}\n`;
  writeFileSync(PATHS.stopped, mine);
  return () => {
    if (read() !== mine) return;
    if (before === null) rmSync(PATHS.stopped, { force: true });
    else writeFileSync(PATHS.stopped, before);
  };
}
