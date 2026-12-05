import { ACCESSES } from "../../convex/lib/commands";
import type { LoginFlow } from "../engine";
import { HOME } from "../home";
import { waitForSignIn } from "./acp";
import { CliAcpEngine, type Cli } from "./cli-acp";

/**
 * Factory's Droid (`droid`, npm droid) over ACP (`droid exec --output-format
 * acp-daemon`), as T3 Code's ACP registry provider drives it:
 *
 *   - It loads, resumes and forks sessions, and takes a prompt while one
 *     runs, so a message sent mid-reply joins it.
 *   - Two ways in: FACTORY_API_KEY (`factory-api-key`), or pairing this
 *     computer with the owner's Factory account: a session asked for before
 *     then is turned away with a code ("Your code: XXXX-XXXX") the owner
 *     confirms at Factory, which Settings shows. The agent signs out over ACP.
 *   - Its own updates are off while Perry runs it, since Settings updates it.
 */
export class DroidEngine extends CliAcpEngine {
  constructor(warn?: (line: string) => void) {
    super({
      kind: "droid", label: "Factory Droid", names: ["droid"], acpArgs: ["exec", "--output-format", "acp-daemon"],
      env: { DROID_DISABLE_AUTO_UPDATE: "true", FACTORY_DROID_AUTO_UPDATE_ENABLED: "false" },
      capabilities: {
        steer: "concurrent-prompt", compaction: { type: "slash-command", command: "/compress" }, approvals: true,
        sandbox: { win32: ACCESSES, darwin: ACCESSES, linux: ACCESSES },
        images: true, modelSwitchInSession: true, usage: "partial", quickTurns: false,
      },
      authMethods: ["factory-api-key"],
      modes: { supervised: [], auto: [], full: [] },
      toolsVia: "auto",
      keys: ["FACTORY_API_KEY"],
    }, warn);
  }

  /** The API key only when there is one: authenticating without it would fail the start. */
  protected authMethods(): string[] {
    return this.key() ? ["factory-api-key"] : [];
  }

  protected isAuthError(error: unknown): boolean {
    return super.isAuthError(error) || /your code:|\bpair(ing)?\b/i.test(error instanceof Error ? error.message : String(error));
  }

  /** Pairing: the code a turned-away session gives, shown until a session starts. */
  protected async signIn(_cli: Cli): Promise<LoginFlow> {
    const said = await this.trySession(HOME);
    if (said === null) return { interaction: null, done: Promise.resolve(), cancel: () => {} };
    const userCode = said.match(/code:?\s*([A-Z0-9]{4,}-[A-Z0-9]{4,})/i)?.[1];
    const url = said.match(/https?:\/\/[^\s"'<>)\]]+/)?.[0];
    if (!userCode) throw new Error(`Factory Droid did not give a pairing code: ${said}`);
    const waiting = waitForSignIn(() => this.canStartSession(HOME), "Pairing with Factory");
    return { interaction: { type: "deviceCode", verificationUrl: url ?? "https://app.factory.ai", userCode }, done: waiting.done, cancel: waiting.cancel };
  }
}
