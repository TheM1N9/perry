import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Assistant's home on this machine, the way Claude Code has ~/.claude and
 * Codex has ~/.codex. Created on setup and whenever the runner starts, and
 * shared by the runner and the dashboard's local media server, so a file
 * anywhere in here can be shown in chat and served from where it is.
 *
 *   runner.json     how this machine's runner connects
 *   codex-results/  finished Codex turns not yet delivered
 *   codex-instructions/  what each Codex thread was last told to follow (instructions.ts)
 *   uploads/        files the owner attached in chat
 *   files/          the agent's own folder for what it makes, organised as it sees fit
 *   steps/          small pictures of Perry's browser for the chat's steps; the newest are kept
 *   skills/         the agent's skills, one folder each with a SKILL.md, found by Codex
 *   logs/           the runner's output when it runs as a background service
 *   claude-models.json  the models Claude Code last said this account has
 *   engine-versions.json  the newest release of each engine's CLI, as last looked up
 *   update-request.json  an update the dashboard asked for, for `perry run` to do
 *   update-result.json   how the last one went, for the dashboard to show
 *   restart-perry-request.json  the dashboard asking the desktop app to restart Perry, to finish an update
 *   default-engine.json  the default engine `perry setup` chose while Perry was not running, for its server to take when it starts
 *   runtime/        Node.js, Bun and pnpm, when the desktop app set Perry up (pet/desktop/runtime.js)
 *   app/            Perry's own files, when the desktop app set him up
 *   engines/        engines' CLIs Perry installed from Settings, one npm folder each (versions.ts, installPlan)
 *
 * PERRY_HOME moves the whole thing.
 */
export const HOME = process.env.PERRY_HOME ?? join(homedir(), ".perry");

export const PATHS = {
  runnerConfig: join(HOME, "runner.json"),
  codexResults: join(HOME, "codex-results"),
  codexInstructions: join(HOME, "codex-instructions"),
  uploads: join(HOME, "uploads"),
  files: join(HOME, "files"),
  steps: join(HOME, "steps"),
  /** An empty folder a chat with someone else runs in: nothing of the owner's is in it. */
  guest: join(HOME, "guest"),
  skills: join(HOME, "skills"),
  logs: join(HOME, "logs"),
  claudeModels: join(HOME, "claude-models.json"),
  engineVersions: join(HOME, "engine-versions.json"),
  updateRequest: join(HOME, "update-request.json"),
  updateResult: join(HOME, "update-result.json"),
  /** The dashboard asking `perry run` to start it again, on where .env.local now says to listen (convex/network.ts). */
  restartRequest: join(HOME, "restart-request.json"),
  /** The dashboard asking the desktop app on this computer to restart the whole of Perry, `perry run` too (convex/updates.ts restartPerry). */
  restartPerryRequest: join(HOME, "restart-perry-request.json"),
  engineChoice: join(HOME, "default-engine.json"),
  runtime: join(HOME, "runtime"),
  engines: join(HOME, "engines"),
};

/** The folders of the desktop app's tools for Perry (pet/desktop/runtime.js, binDirs), whether there or not. */
export function runtimeBins(platform: NodeJS.Platform = process.platform): string[] {
  return [join(PATHS.runtime, "node", platform === "win32" ? "" : "bin"), join(PATHS.runtime, "bun", "bin"), join(PATHS.runtime, "pnpm")];
}

/** Where Perry installs an engine's CLI himself, and the folder its programs land in. */
export const engineDir = (kind: string) => join(PATHS.engines, kind);
export const engineBin = (kind: string) => join(engineDir(kind), "node_modules", ".bin");

/** The folders of the engines Perry installed himself, those that are there. */
export function engineBins(): string[] {
  try {
    return readdirSync(PATHS.engines).map(engineBin).filter((dir) => existsSync(dir));
  } catch {
    // None installed yet.
    return [];
  }
}

export function ensureHome() {
  for (const dir of [HOME, PATHS.codexResults, PATHS.uploads, PATHS.files, PATHS.skills]) mkdirSync(dir, { recursive: true });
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
  mkdirSync(HOME, { recursive: true });
  writeFileSync(PATHS.runnerConfig, JSON.stringify(config, null, 2), { encoding: "utf8", mode: 0o600 });
}
