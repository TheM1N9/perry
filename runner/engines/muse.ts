import { ACCESSES } from "../../convex/lib/commands";
import type { LoginFlow } from "../engine";
import { CliAcpEngine, type Cli } from "./cli-acp";

/**
 * Muse Code, Meta's coding agent CLI (`muse`), over its ACP server (`muse
 * acp`, behind MUSE_EXPERIMENTAL_ACP). T3 Code drives Muse over Muse's own
 * protocol (`muse serve`); Perry uses ACP, which it already speaks:
 *
 *   - It loads and resumes sessions, takes Perry's tools over HTTP, and
 *     takes images.
 *   - Its CLI has no way to say whether it is signed in: Perry goes by
 *     whether a session starts ("log in to Muse before opening a session"
 *     when not).
 *   - `muse login` signs in with a code shown in a browser; `muse logout`.
 *   - Muse updates itself; MUSE_NO_AUTO_UPDATE keeps it from doing so while
 *     Perry runs it, since Settings updates it.
 */
export class MuseEngine extends CliAcpEngine {
  constructor(warn?: (line: string) => void) {
    super({
      kind: "muse", label: "Muse Code", names: ["muse"], acpArgs: ["acp"],
      env: { MUSE_EXPERIMENTAL_ACP: "on", MUSE_NO_AUTO_UPDATE: "1" },
      capabilities: {
        steer: "queue", compaction: { type: "none" }, approvals: true,
        sandbox: { win32: ACCESSES, darwin: ACCESSES, linux: ACCESSES },
        images: true, modelSwitchInSession: true, usage: "partial", quickTurns: false,
      },
      authMethods: [],
      modes: { supervised: [], auto: [], full: [] },
      toolsVia: "auto",
    }, warn);
  }

  protected signIn(cli: Cli): Promise<LoginFlow> {
    return this.signInBy(cli, ["login"], "muse login");
  }

  protected logoutArgs() { return ["logout"]; }
}
