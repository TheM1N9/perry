import { ACCESSES } from "../../convex/lib/commands";
import type { LoginFlow } from "../engine";
import { CliAcpEngine, type Cli } from "./cli-acp";

/**
 * GitHub Copilot's coding agent CLI (`copilot`, npm @github/copilot) over ACP
 * (`copilot --acp`), as T3 Code's ACP registry provider drives it:
 *
 *   - It loads sessions, takes Perry's tools over HTTP, and takes images.
 *   - It uses the CLI's own sign-in, or a token in COPILOT_GITHUB_TOKEN,
 *     GH_TOKEN or GITHUB_TOKEN; its CLI has no way to say whether it is
 *     signed in, so Perry goes by whether a session starts.
 *   - `copilot login` signs in with GitHub's device code; the agent signs out
 *     over ACP.
 */
export class CopilotEngine extends CliAcpEngine {
  constructor(warn?: (line: string) => void) {
    super({
      kind: "copilot", label: "GitHub Copilot", names: ["copilot"], acpArgs: ["--acp"],
      capabilities: {
        steer: "queue", compaction: { type: "slash-command", command: "/compact" }, approvals: true,
        sandbox: { win32: ACCESSES, darwin: ACCESSES, linux: ACCESSES },
        images: true, modelSwitchInSession: true, usage: "partial", quickTurns: false,
      },
      authMethods: [],
      modes: { supervised: [], auto: [], full: [] },
      toolsVia: "auto",
      keys: ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"],
    }, warn);
  }

  protected signIn(cli: Cli): Promise<LoginFlow> {
    return this.signInBy(cli, ["login"], "copilot login");
  }
}
