import { ACCESSES } from "../../convex/lib/commands";
import type { LoginFlow } from "../engine";
import { CliAcpEngine, type Cli } from "./cli-acp";

/**
 * Kimi Code, Moonshot's coding agent CLI (`kimi`, npm @moonshot-ai/kimi-code),
 * over ACP (`kimi acp`), as T3 Code's ACP registry provider drives it:
 *
 *   - It loads and resumes sessions and takes Perry's tools over HTTP.
 *   - Its CLI has no way to say whether it is signed in, so Perry goes by
 *     whether a session starts.
 *   - `kimi login` signs in with a device code; `kimi logout`.
 */
export class KimiEngine extends CliAcpEngine {
  constructor(warn?: (line: string) => void) {
    super({
      kind: "kimi", label: "Kimi Code", names: ["kimi"], acpArgs: ["acp"],
      capabilities: {
        steer: "queue", compaction: { type: "slash-command", command: "/compact" }, approvals: true,
        sandbox: { win32: ACCESSES, darwin: ACCESSES, linux: ACCESSES },
        images: false, modelSwitchInSession: true, usage: "partial", quickTurns: false,
      },
      authMethods: [],
      modes: { supervised: [], auto: [], full: [] },
      toolsVia: "auto",
    }, warn);
  }

  protected signIn(cli: Cli): Promise<LoginFlow> {
    return this.signInBy(cli, ["login"], "kimi login");
  }

  protected logoutArgs() { return ["logout"]; }
}
