import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canInstall, versionIn } from "../../convex/lib/engines";
import type { EngineModel, EngineStatus, LoginFlow, PerryTools } from "../engine";
import { engineDir, HOME } from "../home";
import { updateCommand } from "../versions";
import { AcpEngine, modelsOr, waitForSignIn, type AcpLaunch, type AcpOptions } from "./acp";
import { openTerminalProcess } from "../terminal-process";
import { commandOf, runCli } from "./process";

/**
 * The coding agents T3 Code drives that Perry runs through their own CLI's
 * ACP server (ported from T3 Code, github.com/pingdotgg/t3code, MIT): fx,
 * Kiro, Muse Code, Pi, GitHub Copilot, Factory Droid, Kimi Code, Devin, the
 * Gemini CLI and Cursor. Each says how to start it, how to ask its CLI
 * whether it is signed in and which models it has, and how it signs in; the
 * turn itself is AcpEngine's.
 *
 * Installed by Perry from Settings into ~/.perry/engines/<engine>
 * (runner/versions.ts installPlan) or by the owner, and found on PATH either
 * way. PERRY_<ENGINE>_COMMAND names another command (tests point it at the
 * stand-in agent, artifacts/engine-acp/fake-agent.ts).
 *
 * Where the CLI cannot say whether it is signed in, Perry goes by what it last
 * saw: a session that started, or one turned away for want of a sign-in, and
 * signing in from Settings first tries a session before running the CLI's
 * sign-in. That is kept in ~/.perry/engines/<engine>/signin.json, a yes or no
 * and nothing of the account.
 */

export type Cli = { command: string; args: string[] };

export type CliAcpSpec = AcpOptions & {
  /** The CLI's names, tried in this order. */
  names: string[];
  /** What starts its ACP server. */
  acpArgs: string[];
  /** Added to the agent's environment, and the CLI's for its other commands. */
  env?: Record<string, string>;
  /** Its version in what `--version` printed; else the first version-like word. */
  version?: (output: string) => string | undefined;
  /** Variables any one of which signs it in without a sign-in (API keys). */
  keys?: string[];
  /** The ways in the owner picks from in Settings. */
  methods?: Array<{ id: string; label: string }>;
  /** Thinking levels for a model no session has shown yet. */
  efforts?: { levels: string[]; default?: string };
  /** Said under it in Settings while it is signed in. */
  note?: string;
};

/** What the CLI says of its sign-in, when it can say. */
export type Account = { signedIn: boolean; label?: string; email?: string; plan?: string };

const strip = (text: string) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07]*\x07/g, "");
const URL_PATTERN = /https?:\/\/[^\s"'<>)\]]+/;
const CODE_PATTERN = /\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/;
const already: LoginFlow = { interaction: null, done: Promise.resolve(), cancel: () => {} };

/**
 * A CLI's own sign-in, run here in a terminal of its own (most need one): the
 * link and code it prints become what Settings shows (a device code, or a
 * page to open; the CLI usually opens it in a browser here too), and it
 * finishes when the CLI does. A CLI that prints neither, and waits, is ended,
 * and Settings says what to run instead, following the sign-in until it shows.
 */
export async function cliSignIn(cli: Cli, args: string[], options: {
  env?: Record<string, string>; what: string; terminal: string; signedIn: () => Promise<boolean>; after?: () => void;
  /** It prints a link and takes the code that page ends on, pasted back (Claude Code's "Paste code here if prompted"): the prompt it shows. */
  paste?: RegExp;
}): Promise<LoginFlow> {
  const windows = process.platform === "win32";
  const env = Object.fromEntries(Object.entries({ ...process.env, ...options.env }).filter((entry): entry is [string, string] => entry[1] !== undefined));
  // As spawnEngine does it: a .cmd shim runs under cmd.exe on Windows. The command line goes to node-pty as one
  // string, which it passes as is; as a list it would quote it again, in a way cmd.exe does not read.
  const terminal = await openTerminalProcess(
    windows ? process.env.COMSPEC || "cmd.exe" : cli.command,
    windows ? `/d /s /c "${[cli.command, ...cli.args, ...args].map((arg) => /[\s"&|<>^()%!]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg).join(" ")}"` : [...cli.args, ...args],
    { name: "xterm-color", cols: 120, rows: 40, cwd: HOME, env },
  );
  let printed = "";
  let status: number | null | undefined;
  let pressed = false;
  // All it prints is kept until it exits, so a failure after the link says the CLI's own last words.
  const keep = terminal.onData((chunk) => { printed = (printed + chunk).slice(-20_000); });
  const exited = new Promise<number | null>((done) => { terminal.onExit(({ exitCode }) => { keep.dispose(); status = exitCode; done(exitCode); }); });
  const shown = await new Promise<{ url?: string; code?: string } | null>((done) => {
    let settle: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => finish(), 30_000);
    const reading = terminal.onData(() => {
      const text = strip(printed);
      // "Press Enter to open the browser": it is opened here, as asked.
      if (!pressed && /press (enter|return)/i.test(text)) { pressed = true; terminal.write("\r"); }
      const url = URL_PATTERN.test(text), code = !options.paste && CODE_PATTERN.test(text);
      // A code may come a line after its link.
      if (url && code) finish();
      else if (url && !settle) settle = setTimeout(finish, 1_500);
    });
    function finish() {
      clearTimeout(timer);
      clearTimeout(settle);
      reading.dispose();
      const text = strip(printed);
      const url = text.match(URL_PATTERN)?.[0];
      const code = options.paste ? undefined : text.match(CODE_PATTERN)?.[1];
      done(url || code ? { url, code } : null);
    }
    void exited.then(() => finish());
  });
  const after = <T,>(work: Promise<T>) => work.finally(() => options.after?.());
  let cancelled = false;
  const failed = (code: number | null) => {
    if (code === 0) return;
    if (cancelled) throw new Error("Signing in was cancelled.");
    const last = strip(printed).trim().split("\n").map((line) => line.trim()).filter(Boolean).at(-1);
    throw new Error(last || `${options.what} did not finish.`);
  };
  if (shown?.url || shown?.code) {
    const interaction = shown.code
      ? { type: "deviceCode" as const, verificationUrl: shown.url ?? "", userCode: shown.code }
      : { type: "browser" as const, url: shown.url!, ...(options.paste?.test(strip(printed)) ? { needsCode: true as const } : {}) };
    // Not finished in ten minutes: given up on, as waitForSignIn does.
    const cap = setTimeout(() => terminal.kill(), 10 * 60_000);
    return {
      interaction,
      done: after(exited.finally(() => clearTimeout(cap)).then(failed)),
      cancel: () => { cancelled = true; terminal.kill(); },
      // The code goes to the CLI's own prompt; Perry keeps nothing of it.
      ...("needsCode" in interaction ? { submitCode: (pasted: string) => terminal.write(`${pasted.trim()}\r`) } : {}),
    };
  }
  // It finished without asking anything: signed in already, or failed.
  if (status !== undefined) {
    failed(status);
    return { interaction: null, done: after(Promise.resolve()), cancel: () => {} };
  }
  terminal.kill();
  const waiting = waitForSignIn(options.signedIn, options.what);
  return { interaction: { type: "terminal", command: options.terminal }, done: after(waiting.done), cancel: waiting.cancel };
}

export abstract class CliAcpEngine extends AcpEngine {
  protected cli: Cli | null = null;
  /** The CLI's model list, asked again after a while. */
  private listed: { at: number; models: EngineModel[] } | null = null;
  /** What the CLI said of its sign-in, asked again after a minute (a status probe runs with every check-in). */
  private asked: { at: number; account: Account | undefined } | null = null;
  /** The CLI found and its version, looked for again after ten minutes, or a minute when it was not there; reload() forgets it. */
  private looked: { at: number; found: { cli: Cli; version: string } | null } | null = null;

  constructor(protected readonly spec: CliAcpSpec, warn?: (line: string) => void) {
    super(spec, warn);
  }

  // --- The CLI -----------------------------------------------------------------

  private get variable() { return `PERRY_${this.kind.toUpperCase()}_COMMAND`; }

  /** The CLI: the override, else the first of its names that prints a version. */
  protected async find(): Promise<{ cli: Cli; version: string } | null> {
    if (this.looked && Date.now() - this.looked.at < (this.looked.found ? 10 * 60_000 : 60_000)) return this.looked.found;
    const found = await this.look();
    this.looked = { at: Date.now(), found };
    return found;
  }

  private async look(): Promise<{ cli: Cli; version: string } | null> {
    const candidates: Cli[] = process.env[this.variable] ? [commandOf(this.variable, this.spec.names[0])] : this.spec.names.map((name) => ({ command: name, args: [] }));
    for (const cli of candidates) {
      const ran = await runCli(cli, ["--version"], 15_000, { ...process.env, ...this.spec.env }).catch(() => null);
      if (ran?.code !== 0) continue;
      const output = strip(`${ran.stdout}\n${ran.stderr}`);
      const version = this.spec.version ? this.spec.version(output) : versionIn(output);
      if (!version) continue;
      this.cli = cli;
      return { cli, version };
    }
    this.cli = null;
    return null;
  }

  protected async need(): Promise<Cli> {
    const cli = this.cli ?? (await this.find())?.cli;
    if (!cli) throw new Error(this.installMessage());
    return cli;
  }

  /** The CLI's other commands, with its environment. */
  protected run(cli: Cli, args: string[], timeoutMs = 20_000) {
    return runCli(cli, args, timeoutMs, { ...process.env, ...this.spec.env });
  }

  protected async launch(): Promise<AcpLaunch> {
    const cli = await this.need();
    return { command: cli.command, args: [...cli.args, ...this.spec.acpArgs], env: { ...this.spec.env, ...await this.launchEnv() } };
  }

  /** More of the agent's environment, worked out as it starts (a key from Settings). */
  protected async launchEnv(): Promise<Record<string, string>> { return {}; }

  /** The CLI's command, for its update: not when the override runs it through another program. */
  where(): string | undefined {
    if (process.env[this.variable]) { const cli = commandOf(this.variable, this.spec.names[0]); return cli.args.length ? undefined : cli.command; }
    return this.cli?.command ?? this.spec.names[0];
  }

  /** Its version is asked again; its agent keeps running until it next starts. */
  forget(): void {
    this.looked = null;
  }

  /** Its agent ends with the old CLI, and what it said is asked again. */
  reload(): void {
    this.kill();
    this.cli = null;
    this.looked = null;
    this.listed = null;
    this.asked = null;
  }

  protected installMessage(): string {
    if (!canInstall(this.kind, process.platform)) return `${this.label} isn't made for ${process.platform === "win32" ? "Windows" : "this system"}, so Perry can't run it here.`;
    return `Install ${this.label} with the Install button, then sign in here.`;
  }

  // --- Signed in -------------------------------------------------------------------

  private get signInPath() { return join(engineDir(this.kind), "signin.json"); }

  /** What Perry last saw of the sign-in; undefined, nothing yet. */
  protected seen(): boolean | undefined {
    try { return (JSON.parse(readFileSync(this.signInPath, "utf8")) as { signedIn?: boolean }).signedIn; } catch { return undefined; }
  }

  protected onSignIn(signedIn: boolean): void {
    // A sign-out or a rejection ends a cached "signed in", even with nothing new to note.
    if (!signedIn) this.asked = null;
    if (this.seen() === signedIn) return;
    try {
      mkdirSync(engineDir(this.kind), { recursive: true });
      writeFileSync(this.signInPath, JSON.stringify({ signedIn, at: new Date().toISOString() }));
    } catch { /* only a note: seen again next time */ }
    this.asked = null;
  }

  /** The variable that signs it in, when one is set. */
  protected key(): string | undefined {
    return this.spec.keys?.find((name) => process.env[name]?.trim());
  }

  /** What the CLI says of its sign-in; undefined when it has no way to say, and Perry goes by what it saw. */
  protected async account(_cli: Cli): Promise<Account | undefined> { return undefined; }

  /** The CLI's model list, when it has one; asked only while signed in. */
  protected async models(_cli: Cli): Promise<EngineModel[]> { return []; }

  private async accountOf(cli: Cli): Promise<Account> {
    if (!this.asked || Date.now() - this.asked.at > 60_000) this.asked = { at: Date.now(), account: await this.account(cli) };
    const said = this.asked.account;
    if (said) return said;
    const key = this.key();
    // A key the agent turned away (GH_TOKEN set for something else) is not a sign-in.
    if (key && this.seen() !== false) return { signedIn: true, label: key };
    return { signedIn: this.seen() === true };
  }

  /** The CLI's models with the thinking levels sessions showed for each, else what sessions showed. */
  private async modelList(cli: Cli): Promise<EngineModel[]> {
    if (!this.listed || Date.now() - this.listed.at > 5 * 60_000) this.listed = { at: Date.now(), models: await this.models(cli).catch(() => []) };
    const learned = new Map(this.learnedModels().map((model) => [model.id, model]));
    const listed = this.listed.models.length ? this.listed.models : [...learned.values()];
    const fallback = this.spec.efforts;
    return listed.map((model) => {
      const seen = learned.get(model.id);
      const efforts = seen?.efforts?.length ? seen.efforts : model.efforts ?? fallback?.levels;
      const defaultEffort = seen?.efforts?.length ? seen.defaultEffort : model.defaultEffort ?? fallback?.default;
      return { ...model, ...(efforts ? { efforts } : {}), ...(defaultEffort && efforts?.includes(defaultEffort) ? { defaultEffort } : {}) };
    });
  }

  async status(): Promise<EngineStatus> {
    const base: EngineStatus = { kind: this.kind, installed: false, signedIn: false, auth: {}, models: [], ...(this.spec.methods ? { methods: this.spec.methods } : {}) };
    const found = await this.find().catch(() => null);
    if (!found) return { ...base, message: this.installMessage() };
    const update = updateCommand(this.kind, this.where());
    try {
      const account = await this.accountOf(found.cli);
      const models = account.signedIn ? modelsOr(await this.modelList(found.cli), this.label) : [];
      return {
        ...base, installed: true, version: found.version, signedIn: account.signedIn, ...(update ? { update } : {}),
        auth: account.signedIn ? { type: this.kind, label: account.label ?? this.label, ...(account.email ? { email: account.email } : {}), ...(account.plan ? { plan: account.plan } : {}) } : {},
        models,
        message: account.signedIn ? this.spec.note : `Sign in to use ${this.label}.`,
      };
    } catch (error) {
      return { ...base, installed: true, version: found.version, ...(update ? { update } : {}), error: error instanceof Error ? error.message : String(error) };
    }
  }

  // --- Signing in and out ----------------------------------------------------

  /**
   * Signed in already (the CLI says so, or, where it cannot say, a session
   * starts) needs nothing; otherwise the CLI's own sign-in (signIn).
   */
  async login(method?: string): Promise<LoginFlow> {
    this.asked = null;
    const cli = await this.need();
    if (!method) {
      const said = await this.account(cli).catch(() => ({ signedIn: false }) as Account);
      if (said?.signedIn) return already;
      if (!said && await this.canStartSession(HOME).catch(() => false)) { this.onSignIn(true); return already; }
    }
    // A running agent keeps the old sign-in.
    this.kill();
    const flow = await this.signIn(cli, method);
    return {
      ...flow,
      // An agent started while it signed in holds the old sign-in: it ends as the sign-in does, before anything is
      // told it is signed in, so a chat started from then on (during the warm-up below) is not ended with it.
      done: flow.done.finally(() => this.kill()).then(async () => {
        this.onSignIn(true);
        // A CLI with no model list of its own: one session now, so the picker has its models before the first chat.
        if (!this.learnedModels().length && !(await this.models(cli).catch(() => [])).length) await this.trySession(HOME).catch(() => null);
      }).finally(() => { this.asked = null; this.listed = null; }),
    };
  }

  /** The CLI's own sign-in, by the way in the owner picked. */
  protected abstract signIn(cli: Cli, method?: string): Promise<LoginFlow>;

  /** Signing in by `args`, as cliSignIn runs it. */
  protected signInBy(cli: Cli, args: string[], terminal: string): Promise<LoginFlow> {
    return cliSignIn(cli, args, {
      env: this.spec.env, what: `Signing in to ${this.label}`, terminal,
      signedIn: async () => {
        this.asked = null;
        const said = await this.account(cli);
        if (said) return said.signedIn;
        // An agent reads the sign-in as it starts: one that turned the session away goes, so the next look starts afresh.
        const started = await this.canStartSession(HOME).catch(() => false);
        if (!started) this.kill();
        return started;
      },
    });
  }

  /** The CLI's sign-out command; undefined, the agent's ACP `logout`, if it has one. */
  protected logoutArgs(): string[] | undefined { return undefined; }

  async logout(): Promise<void> {
    const cli = await this.need();
    const args = this.logoutArgs();
    try {
      if (args) {
        const ran = await this.run(cli, args, 30_000);
        if (ran.code !== 0) throw new Error(strip(ran.stderr || ran.stdout).trim().split("\n").at(-1) || `${this.label}'s sign-out failed.`);
      } else {
        const conn = await this.ensure();
        if (!conn.init.agentCapabilities?.auth?.logout) throw new Error(`${this.label} signs out only from its own app.`);
        await conn.agent.request("logout", {});
      }
      this.onSignIn(false);
    } finally {
      this.asked = null;
      this.listed = null;
      // The running agent still holds the old sign-in.
      this.kill();
    }
  }

  // --- Perry's tools for agents that read MCP servers from their own settings ----

  /** Where the bridge reads the running turn's chat and grant (runner/mcp-bridge.ts, PERRY_MCP_TOOLS_FILE). */
  protected get toolsFile() { return join(engineDir(this.kind), "tools.json"); }

  /**
   * The running turn's tools, for the bridge to read: the runner runs one
   * turn at a time on these engines (no concurrentTurns), so one file holds
   * the turn's chat and grant. Only the owner can read it, like Perry's home.
   */
  protected writeToolsFile(tools: PerryTools | undefined) {
    const env = tools?.stdio.env ?? {};
    mkdirSync(engineDir(this.kind), { recursive: true });
    writeFileSync(this.toolsFile, JSON.stringify({ url: env.PERRY_MCP_URL, token: env.PERRY_MCP_TOKEN, chat: env.PERRY_MCP_CHAT ?? tools?.chat, grant: env.PERRY_MCP_GRANT ?? tools?.grant }), { mode: 0o600 });
    if (process.platform !== "win32") chmodSync(this.toolsFile, 0o600);
  }

  /** The bridge as such an agent starts it: the command, and only the file's path in its environment. */
  protected bridge(tools: PerryTools): { command: string; args: string[]; env: Record<string, string> } {
    return { command: tools.stdio.command, args: tools.stdio.args, env: { PERRY_MCP_TOOLS_FILE: this.toolsFile } };
  }
}
