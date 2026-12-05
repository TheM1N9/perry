import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ACCESSES } from "../../convex/lib/commands";
import type { EngineModel, LoginFlow, PerryTools } from "../engine";
import { engineDir } from "../home";
import type { AcpLaunch } from "./acp";
import { CliAcpEngine, type Account, type Cli } from "./cli-acp";

/**
 * Cursor's agent CLI over ACP (`cursor-agent acp`, also installed as
 * `agent`), signed in with the owner's own Cursor account. From
 * cursor.com/docs/cli/acp and T3 Code's Cursor provider:
 *
 *   - `cursor-agent about --format json` (userEmail null when signed out) is
 *     the status; `cursor-agent models` lists the models.
 *   - The agent offers `cursor_login`, the CLI's own sign-in, which Perry
 *     never reads (the OS keychain or Cursor's auth.json).
 *   - Its modes are agent, plan and ask; Perry uses agent at every access. It
 *     asks before commands and edits; at Full access Perry answers "allow
 *     once" itself.
 *   - It ignores the MCP servers given in session/new and reads them from
 *     .cursor/mcp.json in the folder it starts in, approved with
 *     --approve-mcps. Perry starts it in a folder of its own
 *     (~/.perry/engines/cursor/workspace) whose .cursor/mcp.json names the
 *     stdio bridge, which reads the running turn's chat from a file
 *     (runner/mcp-bridge.ts); nothing is written into the owner's projects or
 *     their own ~/.cursor.
 *   - A prompt while another runs is not taken reliably, so a message sent
 *     mid-reply waits and becomes the next turn. /compress compacts.
 */

const BRIDGE = fileURLToPath(new URL("../mcp-bridge.ts", import.meta.url));

type About = { cliVersion?: string; userEmail?: string | null; subscriptionTier?: string | null };

/** `cursor-agent about`, as JSON or, from an older CLI, as its table. */
export function parseAbout(output: string): About | null {
  try {
    const parsed = JSON.parse(output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1)) as About;
    if (parsed && typeof parsed === "object" && "userEmail" in parsed) return parsed;
  } catch { /* the table, below */ }
  const field = (name: string) => output.match(new RegExp(`${name}\\s+(.+)`, "i"))?.[1]?.trim();
  const email = field("User Email");
  if (!field("CLI Version") && !email) return null;
  return { cliVersion: field("CLI Version"), userEmail: email && !/not logged in/i.test(email) ? email : null, subscriptionTier: field("Subscription Tier") ?? null };
}

/** `cursor-agent models`: one model a line, `<id> - <name>`, the current or default one marked. */
export function parseModels(output: string): EngineModel[] {
  return [...output.matchAll(/^\s*[*-]?\s*([\w.\-[\]:/]+)\s+-\s+(.+?)\s*$/gm)].map((match): EngineModel => {
    const marked = /\((current|default)\)/i.test(match[2]);
    return { id: match[1], name: match[2].replace(/\s*\((current|default)\)\s*/i, "").trim() || match[1], isDefault: marked };
  });
}

export class CursorEngine extends CliAcpEngine {
  constructor(warn?: (line: string) => void) {
    super({
      kind: "cursor", label: "Cursor", names: ["cursor-agent", "agent"], acpArgs: ["--approve-mcps", "acp"],
      // `agent` is a common name: only Cursor's prints a version like 2026.09.18-abc1234.
      version: (output) => output.match(/\b(\d{4}\.\d{1,2}\.\d{1,2}(?:-[0-9a-f]+)?)\b/)?.[1],
      capabilities: {
        steer: "queue", compaction: { type: "slash-command", command: "/compress" }, approvals: true,
        sandbox: { win32: ACCESSES, darwin: ACCESSES, linux: ACCESSES },
        images: true, modelSwitchInSession: true, usage: "unavailable", quickTurns: false,
      },
      authMethods: ["cursor_login"],
      modes: { supervised: ["agent", "code", "default"], auto: ["agent", "code", "default"], full: ["agent", "code", "default"] },
      toolsVia: "none",
    }, warn);
  }

  private get workspace() { return join(engineDir("cursor"), "workspace"); }

  /** Started in Perry's own folder for it, whose .cursor/mcp.json is Perry's tools through the bridge. */
  protected async launch(): Promise<AcpLaunch> {
    const launch = await super.launch();
    mkdirSync(join(this.workspace, ".cursor"), { recursive: true });
    const server = { command: process.execPath, args: [BRIDGE], env: { PERRY_MCP_TOOLS_FILE: this.toolsFile } };
    writeFileSync(join(this.workspace, ".cursor", "mcp.json"), `${JSON.stringify({ mcpServers: { assistant: server } }, null, 2)}\n`);
    return { ...launch, cwd: this.workspace };
  }

  protected async prepareSession(_cwd: string, tools: PerryTools | undefined): Promise<void> {
    this.writeToolsFile(tools);
  }

  protected async account(cli: Cli): Promise<Account> {
    let ran = await this.run(cli, ["about", "--format", "json"], 15_000);
    if (ran.code !== 0) ran = await this.run(cli, ["about"], 15_000);
    const about = parseAbout(`${ran.stdout}\n${ran.stderr}`);
    return about?.userEmail ? { signedIn: true, label: "Cursor", email: about.userEmail, plan: about.subscriptionTier ?? undefined } : { signedIn: false };
  }

  protected async models(cli: Cli): Promise<EngineModel[]> {
    return parseModels((await this.run(cli, ["models"], 30_000)).stdout);
  }

  protected signIn(cli: Cli): Promise<LoginFlow> {
    return this.signInBy(cli, ["login"], `${cli.command.endsWith("agent") && !cli.command.endsWith("cursor-agent") ? "agent" : "cursor-agent"} login`);
  }

  protected logoutArgs() { return ["logout"]; }
}
