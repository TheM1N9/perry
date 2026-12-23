import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ACCESSES } from "../../convex/lib/commands";
import type { LoginFlow, PerryTools } from "../engine";
import { asNode, engineBin, engineDir, perryFile } from "../home";
import { onPath } from "../versions";
import type { ToolCall } from "@agentclientprotocol/sdk/unstable";
import type { AcpLaunch } from "./acp";
import { CliAcpEngine, type Account, type Cli } from "./cli-acp";
import { commandOf } from "./process";

/**
 * Pi, Earendil's coding agent (`pi`, npm @earendil-works/pi-coding-agent),
 * through pi-acp, its ACP adapter (npm pi-acp), which runs one `pi --mode rpc`
 * per session. Perry installs both. T3 Code drives Pi over its RPC mode
 * directly; Perry uses pi-acp, so the turn is AcpEngine's:
 *
 *   - Pi has no approvals of its own, and pi-acp ignores session/new's MCP
 *     servers. So pi-acp runs Pi through a launcher of Perry's
 *     (PI_ACP_PI_COMMAND) that loads a small Perry extension: it adds Perry's
 *     tools (pi.registerMcpServer, the stdio bridge reading the running turn
 *     from a file, runner/mcp-bridge.ts) and asks before each command, edit
 *     and write (ctx.ui.confirm, which pi-acp turns into an ACP permission
 *     request). At Full access Perry answers those itself.
 *   - pi-acp's session "modes" are Pi's thinking levels, also the config
 *     option `thought_level`; it loads sessions.
 *   - Pi signs in per model provider: `pi auth login <provider>` (ChatGPT,
 *     GitHub Copilot or Google, each in a browser), or a provider's API key in
 *     the environment. Signed in is a provider with credentials in Pi's
 *     auth.json (only its names are read) or such a key.
 *
 * PERRY_PI_ACP_COMMAND names another pi-acp (tests).
 */

/** Pi's account sign-ins that finish in a browser or with a device code; Anthropic's needs a code pasted back, so it is left to Pi itself. */
const PROVIDERS = [
  { id: "openai-codex", label: "Sign in with ChatGPT" },
  { id: "github-copilot", label: "Sign in with GitHub Copilot" },
  { id: "google-gemini-cli", label: "Sign in with Google" },
];
/** Perry's tools over stdio, as the runner gives them to every engine (runner/index.ts toolsFor). */
const bridgeFile = () => perryFile("runner", "mcp-bridge");
/** The keys Pi reads for its built-in providers. */
const KEYS = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "XAI_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY", "DEEPSEEK_API_KEY"];
/** Pi's own tools that change things: each waits for the owner below Full access. */
const ASKS = ["bash", "edit", "write"];

/** The extension Perry loads into each Pi it runs. Plain JavaScript, which Pi loads as is. */
const EXTENSION = `// Written by Perry (runner/engines/pi.ts). Rewritten each time Perry starts Pi.
const toolsFile = process.env.PERRY_MCP_TOOLS_FILE;
const bridge = process.env.PERRY_PI_BRIDGE ? JSON.parse(process.env.PERRY_PI_BRIDGE) : null;
const asks = new Set(${JSON.stringify(ASKS)});

export default function (pi) {
  if (bridge && toolsFile) {
    try { pi.registerMcpServer("assistant", { command: bridge.command, args: bridge.args, env: { ...bridge.env, PERRY_MCP_TOOLS_FILE: toolsFile } }); }
    catch (error) { console.error("perry: Perry's tools are not available in Pi: " + (error && error.message || error)); }
  }
  pi.on("tool_call", async (event, ctx) => {
    if (!asks.has(event.toolName) || !ctx.hasUI) return;
    const input = event.input || {};
    const title = event.toolName === "bash" ? "Run: " + input.command : (event.toolName === "edit" ? "Edit " : "Write ") + (input.path || input.file_path || "a file");
    const ok = await ctx.ui.confirm(title, event.toolName === "bash" ? String(input.command || "") : String(input.path || input.file_path || ""));
    if (!ok) return { block: true, reason: "The owner declined this." };
  });
}
`;

export class PiEngine extends CliAcpEngine {
  constructor(warn?: (line: string) => void) {
    super({
      kind: "pi", label: "Pi", names: ["pi"], acpArgs: [],
      capabilities: {
        steer: "queue", compaction: { type: "slash-command", command: "/compact" }, approvals: true,
        sandbox: { win32: ACCESSES, darwin: ACCESSES, linux: ACCESSES },
        images: true, modelSwitchInSession: true, usage: "partial", quickTurns: false,
      },
      authMethods: [],
      // Its ACP modes are thinking levels, set as the chat's effort instead.
      modes: { supervised: [], auto: [], full: [] },
      toolsVia: "none",
      keys: KEYS,
      methods: PROVIDERS,
    }, warn);
  }

  private get dir() { return engineDir("pi"); }

  /** Pi counts as there only with pi-acp beside it: without it no chat can start, and Install brings both. */
  protected async find() {
    const found = await super.find();
    return found && (process.env.PERRY_PI_ACP_COMMAND || onPath(this.adapter().command)) ? found : null;
  }

  /** pi-acp: the override, else the one Perry installed beside Pi, else on PATH. */
  private adapter(): Cli {
    if (process.env.PERRY_PI_ACP_COMMAND) return commandOf("PERRY_PI_ACP_COMMAND", "pi-acp");
    const own = join(engineBin("pi"), process.platform === "win32" ? "pi-acp.cmd" : "pi-acp");
    return { command: existsSync(own) ? own : "pi-acp", args: [] };
  }

  /** The launcher pi-acp runs as Pi: Pi with Perry's extension. One path, as PI_ACP_PI_COMMAND takes. */
  private launcher(pi: Cli): string {
    mkdirSync(this.dir, { recursive: true });
    const extension = join(this.dir, "perry-extension.mjs");
    writeFileSync(extension, EXTENSION);
    const quote = (word: string) => process.platform === "win32" ? `"${word}"` : `'${word.replace(/'/g, `'\\''`)}'`;
    const words = [pi.command, ...pi.args, "--extension", extension].map(quote).join(" ");
    if (process.platform === "win32") {
      const file = join(this.dir, "perry-pi.cmd");
      writeFileSync(file, `@echo off\r\n${words} %*\r\n`);
      return file;
    }
    const file = join(this.dir, "perry-pi");
    writeFileSync(file, `#!/bin/sh\nexec ${words} "$@"\n`);
    chmodSync(file, 0o755);
    return file;
  }

  protected async launch(): Promise<AcpLaunch> {
    const pi = await this.need();
    const adapter = this.adapter();
    return {
      command: adapter.command, args: adapter.args,
      env: { PI_ACP_PI_COMMAND: this.launcher(pi), PERRY_MCP_TOOLS_FILE: this.toolsFile, PERRY_PI_BRIDGE: JSON.stringify({ command: process.execPath, args: [bridgeFile()], env: asNode() }) },
    };
  }

  protected async prepareSession(_cwd: string, tools: PerryTools | undefined): Promise<void> {
    this.writeToolsFile(tools);
  }

  /** The providers with credentials in Pi's auth.json: their names only. */
  private signedInTo(): string[] {
    const dir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
    try { return Object.keys(JSON.parse(readFileSync(join(dir, "auth.json"), "utf8")) as Record<string, unknown>); } catch { return []; }
  }

  /** Signed in: a provider in Pi's auth.json, or a provider's key the agent has not turned away. */
  protected async account(): Promise<Account> {
    const providers = this.signedInTo();
    if (providers.length) return { signedIn: true, label: `Pi (${providers.join(", ")})` };
    const key = this.key();
    return key && this.seen() !== false ? { signedIn: true, label: key } : { signedIn: false };
  }

  /**
   * Perry's extension asks before an edit or write with a yes-or-no confirm, which pi-acp sends as a tool call of
   * kind "other" with the confirm's title and message (the file). Taken as the file change it is, so the owner
   * sees the file and a saved rule for its folder answers it; a command stays a command.
   */
  protected callOf(call: ToolCall): ToolCall {
    const raw = call.rawInput as { method?: unknown; message?: unknown } | undefined;
    const path = raw?.method === "confirm" && /^(Edit|Write) /.test(call.title ?? "") && typeof raw.message === "string" ? raw.message.trim() : "";
    return path && (!call.kind || call.kind === "other") ? { ...call, kind: "edit", locations: [{ path }] } : call;
  }

  protected signIn(cli: Cli, method?: string): Promise<LoginFlow> {
    const provider = PROVIDERS.find((item) => item.id === method)?.id ?? PROVIDERS[0].id;
    return this.signInBy(cli, ["auth", "login", provider], `pi auth login ${provider}`);
  }

  /** Signs out of each provider Perry's buttons sign in to; keys in the environment stay. A provider still in auth.json after it is a failure. */
  async logout(): Promise<void> {
    const cli = await this.need();
    try {
      let said = "";
      for (const provider of PROVIDERS) {
        const ran = await this.run(cli, ["auth", "logout", provider.id], 30_000);
        if (ran.code !== 0) said = (ran.stderr || ran.stdout).trim().split("\n").at(-1) ?? said;
      }
      const left = this.signedInTo().filter((name) => PROVIDERS.some((provider) => provider.id === name));
      if (left.length) throw new Error(said || `Pi is still signed in to ${left.join(", ")}.`);
      this.onSignIn(false);
    } finally {
      this.kill();
    }
  }
}
