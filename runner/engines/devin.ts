import { ACCESSES } from "../../convex/lib/commands";
import type { EngineModel, LoginFlow } from "../engine";
import { CliAcpEngine, type Account, type Cli } from "./cli-acp";

/**
 * Devin's CLI (`devin`) over ACP (`devin acp`), as T3 Code's ACP registry
 * provider drives it:
 *
 *   - `devin auth status` says whether it is signed in; `devin models` lists
 *     the models. A session starts even when signed out, so that is not a
 *     sign.
 *   - Its modes are accept-edits, smart, ask (read only), plan and bypass.
 *     None asks before edits: Ask and Auto use accept-edits, where commands
 *     still ask, and Full access bypass. Its plan_bypass answer, which leaves
 *     plan mode for good, is never chosen for the owner.
 *   - `devin auth login` signs in in a browser; `devin auth logout`.
 */
export class DevinEngine extends CliAcpEngine {
  constructor(warn?: (line: string) => void) {
    super({
      kind: "devin", label: "Devin", names: ["devin"], acpArgs: ["acp"],
      capabilities: {
        steer: "queue", compaction: { type: "none" }, approvals: true,
        sandbox: { win32: ACCESSES, darwin: ACCESSES, linux: ACCESSES },
        images: false, modelSwitchInSession: true, usage: "partial", quickTurns: false,
      },
      authMethods: [],
      modes: { supervised: ["accept-edits"], auto: ["accept-edits"], full: ["bypass"] },
      toolsVia: "auto",
      neverChoose: ["plan_bypass"],
      note: "Devin has no mode that asks before edits: on Ask its edits go ahead, and its commands wait for you.",
    }, warn);
  }

  protected async account(cli: Cli): Promise<Account> {
    const ran = await this.run(cli, ["auth", "status"]);
    const text = `${ran.stdout}\n${ran.stderr}`;
    if (ran.code !== 0 || /not (logged|signed) in|no credentials/i.test(text)) return { signedIn: false };
    return { signedIn: true, label: "Devin", email: text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] };
  }

  protected async models(cli: Cli): Promise<EngineModel[]> {
    const ran = await this.run(cli, ["models"], 30_000);
    return [...ran.stdout.matchAll(/^\s*[*-]?\s*([\w.:/[\]-]+)(?:\s+-\s+(.+?))?\s*$/gm)]
      .filter((match) => !/^(available|models?)$/i.test(match[1]))
      .map((match) => {
        const marked = /\((current|default)\)/i.test(match[0]);
        return { id: match[1], name: (match[2] ?? match[1]).replace(/\s*\((current|default)\)\s*/i, "").trim() || match[1], isDefault: marked };
      });
  }

  protected signIn(cli: Cli): Promise<LoginFlow> {
    return this.signInBy(cli, ["auth", "login"], "devin auth login");
  }

  protected logoutArgs() { return ["auth", "logout"]; }
}
