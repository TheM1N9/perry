import { ACCESSES } from "../../convex/lib/commands";
import type { EngineModel, LoginFlow } from "../engine";
import { CliAcpEngine, type Account, type Cli } from "./cli-acp";

/**
 * Kiro, Amazon's coding agent CLI (`kiro-cli`), over ACP, as T3 Code drives
 * it (packages/provider-kiro):
 *
 *   - `kiro-cli whoami --format json` is the status ({"account":null} and exit
 *     1 when signed out); KIRO_API_KEY signs it in too.
 *     `kiro-cli chat --list-models --format json` lists the models.
 *   - Started as `kiro-cli acp --agent-engine=v3 --auth-method=cli`, so it
 *     uses the CLI's own sign-in.
 *   - Its mode is the config option `autopilot`: on only at Full access, so
 *     at Ask and Auto it asks before acting.
 *   - The thinking level is the config option `effortLevel`, which it offers
 *     only once a model is set; models the CLI lists may be missing from a
 *     session's list, and are set anyway.
 *   - A message sent mid-reply goes in with `_session/steer`. It cannot
 *     resume a session, so a restarted runner gives the chat's history again.
 *   - Signs in with a device code (`kiro-cli login --use-device-flow`), or
 *     with Google or GitHub in a browser. No Windows build.
 */
export class KiroEngine extends CliAcpEngine {
  constructor(warn?: (line: string) => void) {
    super({
      kind: "kiro", label: "Kiro", names: ["kiro-cli"], acpArgs: ["acp", "--agent-engine=v3", "--auth-method=cli"],
      capabilities: {
        steer: "concurrent-prompt", compaction: { type: "slash-command", command: "/compact" }, approvals: true,
        sandbox: { win32: ACCESSES, darwin: ACCESSES, linux: ACCESSES },
        images: false, modelSwitchInSession: true, usage: "unavailable", quickTurns: false,
      },
      authMethods: [],
      modeOptionId: "autopilot",
      modes: { supervised: ["off"], auto: ["off"], full: ["on"] },
      toolsVia: "stdio",
      allowUnlistedModel: true,
      steerVia: { method: "_session/steer" },
      keys: ["KIRO_API_KEY"],
      methods: [{ id: "builder-id", label: "Sign in with AWS Builder ID" }, { id: "google", label: "Sign in with Google" }, { id: "github", label: "Sign in with GitHub" }],
    }, warn);
  }

  protected async account(cli: Cli): Promise<Account> {
    const ran = await this.run(cli, ["whoami", "--format", "json"]);
    const line = ran.stdout.split("\n").find((row) => row.trim().startsWith("{"));
    const who = line ? JSON.parse(line) as { account?: unknown; accountType?: string; email?: string } : {};
    if (ran.code === 0 && who.account !== null && (who.email || who.accountType)) return { signedIn: true, label: who.accountType ? `Kiro (${who.accountType})` : "Kiro", email: who.email };
    // A key the agent turned away is not a sign-in, as for the shared key fallback (CliAcpEngine.accountOf).
    return this.key() && this.seen() !== false ? { signedIn: true, label: "KIRO_API_KEY" } : { signedIn: false };
  }

  protected async models(cli: Cli): Promise<EngineModel[]> {
    const ran = await this.run(cli, ["chat", "--list-models", "--format", "json"], 30_000);
    const listed = JSON.parse(ran.stdout.slice(ran.stdout.indexOf("{"))) as { models?: Array<{ model_id?: string; model_name?: string }>; default_model?: string };
    return (listed.models ?? []).flatMap((model) => model.model_id ? [{ id: model.model_id, name: model.model_name || model.model_id, isDefault: model.model_id === listed.default_model }] : []);
  }

  protected signIn(cli: Cli, method?: string): Promise<LoginFlow> {
    if (method === "google" || method === "github") return this.signInBy(cli, ["login", "--social", method], `kiro-cli login --social ${method}`);
    return this.signInBy(cli, ["login", "--use-device-flow", "--license", "free"], "kiro-cli login --use-device-flow");
  }

  protected logoutArgs() { return ["logout"]; }
}
