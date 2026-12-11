/**
 * The engines a chat can run on: the coding agents on the owner's computer,
 * each signed in with the owner's own subscription. Every provider T3 Code
 * drives is one (runner/engines; runner/engine.ts says how one is added):
 * its built-in ones (Codex, Claude Code, Cursor, fx, Kiro, Muse Code, Pi,
 * OpenCode, Antigravity) and the agents its ACP registry driver special-cases
 * (GitHub Copilot, Factory Droid, Kimi Code, Devin), with Grok Build and Gemini CLI.
 *
 * Which one Perry uses by default is the owner's choice, made in `perry
 * setup`, on the welcome page or in Settings → Engines, and kept on
 * the installation (installation.ts, defaultEngine). Nothing picks one for
 * them: with none chosen, Perry asks rather than starting a turn.
 *
 * Pure, with no server imports, so the browser bundle and the runner use it too.
 */

export const ENGINES = [
  "codex", "claude", "grok", "cursor", "antigravity", "opencode",
  "fx", "kiro", "muse", "pi", "copilot", "droid", "kimi", "devin", "gemini",
] as const;
export type EngineKind = (typeof ENGINES)[number];

/** The engines a runner drives today (runner/engines/index.ts): the ones the owner can choose as the default. */
export const RUNNABLE_ENGINES: readonly EngineKind[] = ENGINES;
export const isRunnable = (value: unknown): value is EngineKind => (RUNNABLE_ENGINES as readonly unknown[]).includes(value);

/**
 * A chat with someone other than the owner runs only on an engine that can be
 * locked down for the turn: no shell, no reading or writing files, no computer
 * or browser, only Perry's guest tools (runner/engine.ts, guestLockdown). Each
 * runner says which of its engines can, with their status. A runner from
 * before it said so locked down only Codex (issue #148): that is what it is
 * taken to offer. A fact about those runners, not a pick.
 */
export const LOCKED_DOWN_BEFORE: EngineKind = "codex";

/** Perry's tools a chat with someone else gets (convex/mcp.ts), and nothing else: by name, for the runner too. */
export const GUEST_TOOLS = ["remember", "recall", "read_memory", "forget", "tell_owner", "react_to_message"] as const;

/**
 * Perry's tools an engine with tool search (Claude Code) keeps loaded from the
 * start instead of deferring them behind a search (convex/mcp.ts marks them
 * `anthropic/alwaysLoad`): those most turns use, so using one never waits for
 * a ToolSearch round-trip first. The rest stay deferred, to keep the prompt small.
 */
export const ALWAYS_LOADED_TOOLS = [
  "remember", "recall", "forget", "brain_read", "brain_search", "brain_write",
  "add_todo", "list_todos", "update_todo", "create_job", "internet_search", "internet_read", "share_file",
  // A chat with someone else lists only its own few tools (GUEST_TOOLS).
  "read_memory", "tell_owner",
] as const;

/** Preparation writes its own plan/result and verified milestones only; MCP checks the linked task and goal. */
export const PREPARATION_TOOLS = [
  "brain_search", "brain_read", "brain_list", "brain_neighbors", "recall", "search_chats", "read_chat", "read_chat_attachment", "read_page",
  "list_connectors", "find_action", "run_action", "internet_read", "internet_search", "internet_status", "status_report",
  "list_jobs", "list_engines", "list_todos", "library_list", "library_find", "list_meetings", "read_meeting_transcript",
  "set_plan", "finish_task", "update_goal",
] as const;

/** What a turn is refused with while the owner has not chosen an engine for Perry, nor a model for the chat. */
export const NO_ENGINE = "Perry has no default engine yet. Choose one in Settings → Engines, or pick a model for this chat, then send it again.";

export const ENGINE_LABELS: Record<EngineKind, string> = {
  codex: "Codex",
  claude: "Claude Code",
  grok: "Grok Build",
  cursor: "Cursor",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  fx: "fx",
  kiro: "Kiro",
  muse: "Muse Code",
  pi: "Pi",
  copilot: "GitHub Copilot",
  droid: "Factory Droid",
  kimi: "Kimi Code",
  devin: "Devin",
  gemini: "Gemini CLI",
};

/** What the sign-in button says: the account the owner signs in with. */
export const SIGN_IN_LABELS: Record<EngineKind, string> = {
  codex: "Sign in with ChatGPT",
  claude: "Sign in with Claude",
  grok: "Sign in with Grok",
  cursor: "Sign in with Cursor",
  antigravity: "Sign in with Google",
  opencode: "Sign in with OpenCode",
  fx: "Sign in to fx",
  kiro: "Sign in with Kiro",
  muse: "Sign in with Meta",
  pi: "Sign in to Pi",
  copilot: "Sign in with GitHub",
  droid: "Sign in with Factory",
  kimi: "Sign in with Kimi",
  devin: "Sign in with Devin",
  gemini: "Sign in with Google",
};

/**
 * Where Perry installs an engine's CLI from when it isn't on the computer (Settings → Engines, Install), into
 * ~/.perry/engines/<engine> with no admin rights (runner/versions.ts, installPlan):
 *
 *   npm       its npm package, with npm's --prefix (CLI_PACKAGES); `with` are more packages it needs beside it
 *   registry  its build for this computer as the ACP registry lists it (cdn.agentclientprotocol.com), checked
 *             against the registry's SHA-256 where it gives one (runner/engine-download.ts)
 *   script    its maker's own installer, told to put it in Perry's folder
 *
 * `platforms` limits it to the systems it is made for; elsewhere Settings says so in plain words.
 */
export type CliSource =
  | { type: "npm"; package: string; with?: string[] }
  | { type: "registry"; id: string; platforms?: NodeJS.Platform[] }
  | { type: "script"; url: string; dirVariable: string; platforms: NodeJS.Platform[] };

export const CLI_SOURCES: Partial<Record<EngineKind, CliSource>> = {
  codex: { type: "npm", package: "@openai/codex" },
  claude: { type: "npm", package: "@anthropic-ai/claude-code" },
  grok: { type: "npm", package: "@xai-official/grok" },
  // OpenCode 2, which Perry needs, ships as GitHub builds (npm's opencode-ai is the 1.x line).
  opencode: { type: "registry", id: "opencode" },
  cursor: { type: "registry", id: "cursor" },
  kiro: { type: "registry", id: "kiro", platforms: ["darwin", "linux"] },
  muse: { type: "registry", id: "muse-code" },
  devin: { type: "registry", id: "devin" },
  fx: { type: "script", url: "https://fx.sh/setup.sh", dirVariable: "FX_INSTALL_DIR", platforms: ["darwin", "linux"] },
  pi: { type: "npm", package: "@earendil-works/pi-coding-agent", with: ["pi-acp"] },
  copilot: { type: "npm", package: "@github/copilot" },
  droid: { type: "npm", package: "droid" },
  kimi: { type: "npm", package: "@moonshot-ai/kimi-code" },
  gemini: { type: "npm", package: "@google/gemini-cli" },
};

/** Whether Perry can install this engine's CLI on a computer of this kind (undefined: any). */
export function canInstall(kind: EngineKind, platform?: NodeJS.Platform): boolean {
  const source = CLI_SOURCES[kind];
  if (!source) return false;
  return !platform || !("platforms" in source) || !source.platforms || source.platforms.includes(platform);
}

/**
 * The engine Perry suggests to someone with no AI plan: OpenCode's free models need no account, so it is
 * ready once installed (runner/engines/opencode.ts). The dashboard's first page offers it when nothing else is found.
 */
export const FREE_ENGINE: EngineKind = "opencode";

/**
 * The desktop apps that say an engine's account is probably on this computer: signing in to the engine's CLI
 * is then the same account. `name` is what Perry calls the app; `mac` is the bundle in /Applications or
 * ~/Applications, `win` its folder in %LOCALAPPDATA%\Programs (or %LOCALAPPDATA% itself). The runner looks
 * for them with a plain file check (runner/apps.ts) and reports a find as the engine's `app`.
 */
export const ENGINE_APPS: Partial<Record<EngineKind, Array<{ name: string; mac?: string; win?: string }>>> = {
  claude: [{ name: "Claude", mac: "Claude.app", win: "AnthropicClaude" }],
  codex: [{ name: "ChatGPT", mac: "ChatGPT.app" }, { name: "Codex", mac: "Codex.app", win: "Codex" }],
  cursor: [{ name: "Cursor", mac: "Cursor.app", win: "cursor" }],
  kiro: [{ name: "Kiro", mac: "Kiro.app", win: "Kiro" }],
  antigravity: [{ name: "Antigravity", mac: "Antigravity.app", win: "Antigravity" }],
  opencode: [{ name: "OpenCode", mac: "OpenCode.app", win: "OpenCode" }],
  grok: [{ name: "Grok", mac: "Grok.app" }],
  copilot: [{ name: "GitHub Copilot", mac: "GitHub Copilot.app" }],
  devin: [{ name: "Devin", mac: "Devin.app", win: "Devin" }],
  droid: [{ name: "Factory", mac: "Factory.app", win: "Factory" }],
};

export const isEngine = (value: unknown): value is EngineKind => (ENGINES as readonly unknown[]).includes(value);

/**
 * The engine a chat, turn or job was set to, if any. Nothing stands in for an
 * unset one: a chat or job without its own follows the owner's default engine
 * (installation.ts, engineFor), and an install from before engines had its
 * rows set to Codex, what they ran on, when it was brought forward.
 */
export const engineOf = (item?: { engine?: EngineKind } | null): EngineKind | undefined => item?.engine;

/**
 * What the owner does to finish signing an engine in. Perry never proxies a
 * vendor's web sign-in and never sees its tokens: it shows a page to open, a
 * code to enter, or a command to run on the computer, and the engine's own
 * CLI keeps the credentials there.
 */
export type LoginInteraction =
  /** `needsCode`: the page ends on a code that the CLI waits for, to paste back (engines.submitAuthCode). */
  | { type: "browser"; url: string; needsCode?: boolean }
  | { type: "deviceCode"; verificationUrl: string; userCode: string }
  | { type: "terminal"; command: string }
  | { type: "credentials"; message: string };

/**
 * A model as pickers and commands name it: "<engine>/<model id>", so the same
 * id on two engines stays two choices. A bare id names no engine: the caller
 * keeps the chat's.
 */
export const modelKey = (engine: EngineKind, id: string) => `${engine}/${id}`;

export function parseModelKey(key: string): { engine?: EngineKind; id: string } {
  const slash = key.indexOf("/");
  const engine = slash > 0 ? key.slice(0, slash) : "";
  return isEngine(engine) ? { engine, id: key.slice(slash + 1) } : { id: key };
}

// --- Versions -----------------------------------------------------------------

/**
 * The oldest version of each engine's CLI that Perry works with. Below it the
 * engine takes no new turns, and says which command updates it, rather than
 * failing half-way through one. Each is the first release with everything
 * Perry's engine for that CLI relies on:
 *
 *   codex   0.136.0  skills/extraRoots/set, the newest of the app-server
 *                    methods Perry calls (Perry's skills). ChatGPT's device
 *                    code for signing in from Settings (0.118), permission
 *                    requests (0.113) and MCP servers' questions (0.111) came
 *                    before it.
 *   claude  2.1.111  the xhigh effort Perry offers. `claude auth status --json`
 *                    (2.1.41) and each model's effort levels (2.1.49) came
 *                    before it.
 *   grok    1.0.0    Grok Build's first stable release, and the line Perry was
 *                    built and run on. The flags, the sign-in methods, the model
 *                    and reasoning_effort options and the autoMode setting that
 *                    keeps it asking are all there.
 *
 * Antigravity has none: Perry downloads the one version it pins
 * (runner/engines/antigravity.ts), so a newer one comes with Perry itself.
 */
export const MINIMUM_VERSIONS: Partial<Record<EngineKind, string>> = { codex: "0.136.0", claude: "2.1.111", grok: "1.0.0" };

/** Each CLI's package on npm, where its releases are published and its newest version is looked up (runner/versions.ts). */
export const CLI_PACKAGES: Partial<Record<EngineKind, string>> = Object.fromEntries(
  Object.entries(CLI_SOURCES).flatMap(([kind, source]) => source.type === "npm" ? [[kind, source.package]] : []),
);

/** The version in what a CLI prints, such as "codex-cli 0.157.1", "2.1.283 (Claude Code)" or "grok 1.0.41 (4220f3b)". */
export const versionIn = (text?: string): string | undefined => text?.match(/\d+\.\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?/)?.[0];

/** Below zero when `a` is older than `b`, above when newer. A pre-release (1.0.45-alpha.1) comes before its release. */
export function compareVersions(a: string, b: string): number {
  const split = (version: string) => {
    const dash = version.indexOf("-");
    const core = dash < 0 ? version : version.slice(0, dash);
    return { parts: core.split(".").map((part) => Number.parseInt(part, 10) || 0), pre: dash < 0 ? undefined : version.slice(dash + 1) };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.parts.length, y.parts.length); i++) {
    const difference = (x.parts[i] ?? 0) - (y.parts[i] ?? 0);
    if (difference) return Math.sign(difference);
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1;
  if (y.pre === undefined) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/**
 * An engine's CLI that should be updated: "required" when it is older than
 * Perry works with, so it takes no new turns until it is; "available" when a
 * newer release is out. `command` updates it on that computer, for the way it
 * was installed there.
 */
export type EngineUpdate = { need: "required" | "available"; version: string; minimum?: string; latest?: string; command: string };

/** Whether an engine's CLI should be updated, from its version, the newest release known and the command its computer gave. */
export function updateOf(status: { kind: EngineKind; version?: string; latest?: string; update?: string }): EngineUpdate | undefined {
  const version = versionIn(status.version);
  const pkg = CLI_PACKAGES[status.kind];
  // A CLI Perry has no source for (Antigravity, which it pins) is never updated here; one that is not on npm
  // only with the command its computer gave.
  const command = status.update || (pkg ? `npm install -g ${pkg}@latest` : undefined);
  if (!version || !CLI_SOURCES[status.kind] || !command) return undefined;
  const latest = status.latest && compareVersions(status.latest, version) > 0 ? status.latest : undefined;
  const minimum = MINIMUM_VERSIONS[status.kind];
  if (minimum && compareVersions(version, minimum) < 0) return { need: "required", version, minimum, ...(latest ? { latest } : {}), command };
  return latest ? { need: "available", version, latest, command } : undefined;
}

/** Why an engine takes no new turns until it is updated, and how: what the chat, the pet and the phone say. */
export function refusal(label: string, update: EngineUpdate, computer?: string): string {
  return `${label} ${update.version}${computer ? ` on ${computer}` : ""} is too old for Perry, which needs ${update.minimum} or newer. ` +
    `Update it${computer ? " on that computer" : ""}: ${update.command}`;
}
