import { ACCESSES } from "../../convex/lib/commands";
import { compareVersions } from "../../convex/lib/engines";
import type { EngineModel, LoginFlow } from "../engine";
import { CliAcpEngine, type Account, type Cli } from "./cli-acp";

/** The first fx whose ACP server takes `/compact`. */
const COMPACTS_FROM = "0.0.19";

/**
 * fx, Vercel's coding agent CLI, over ACP (`fx acp`), as T3 Code drives it
 * (packages/provider-fx):
 *
 *   - `fx status --json` says whether it is signed in (`auth` is "missing"
 *     when not) and its model; `fx models --json` lists the models.
 *   - Its mode is the session config option `mode`: ask, auto (`code` before
 *     0.0.14) and full-access. fx keeps the last mode across sessions, so a
 *     session's first mode write always goes out.
 *   - The thinking level is the config option `effort`: auto, low, medium,
 *     high, xhigh and max.
 *   - `_meta.fx.profileMcpServers` keeps the MCP servers of the owner's fx
 *     profile alongside Perry's; a prompt sent mid-reply with
 *     `_meta.fx.steer` joins the running one (fx 0.0.18 and later).
 *   - `/compact` as a prompt of its own compacts the session (fx 0.0.19 and
 *     later; an older one would answer it as a message, so it is not offered).
 *   - It signs in with a Vercel account, ChatGPT or Grok (`fx login <way>`).
 *   - Installed with fx's own installer into Perry's folder (FX_INSTALL_DIR),
 *     on macOS and Linux; `fx upgrade` updates it.
 */
export class FxEngine extends CliAcpEngine {
  /** The model `fx status` named last: its default. */
  private current: string | undefined;

  constructor(warn?: (line: string) => void) {
    super({
      kind: "fx", label: "fx", names: ["fx"], acpArgs: ["acp"],
      capabilities: {
        steer: "concurrent-prompt", compaction: { type: "none" }, approvals: true,
        sandbox: { win32: ACCESSES, darwin: ACCESSES, linux: ACCESSES },
        images: true, modelSwitchInSession: true, usage: "partial", quickTurns: false,
      },
      authMethods: [],
      modes: { supervised: ["ask"], auto: ["auto", "code", "ask"], full: ["full-access"] },
      toolsVia: "auto",
      sessionMeta: { fx: { profileMcpServers: true } },
      forceFirstModeWrite: true,
      allowUnlistedModel: true,
      steerVia: { meta: { fx: { steer: true } } },
      efforts: { levels: ["auto", "low", "medium", "high", "xhigh", "max"], default: "medium" },
      methods: [{ id: "vercel", label: "Sign in with Vercel" }, { id: "codex", label: "Sign in with ChatGPT" }, { id: "grok", label: "Sign in with Grok" }],
    }, warn);
  }

  /** What this fx can do goes by its version, looked for again after an update. */
  protected async find() {
    const found = await super.find();
    this.capabilities.compaction = found && compareVersions(found.version, COMPACTS_FROM) >= 0 ? { type: "slash-command", command: "/compact" } : { type: "none" };
    return found;
  }

  protected async account(cli: Cli): Promise<Account> {
    const ran = await this.run(cli, ["status", "--json"]);
    const at = ran.stdout.indexOf("{");
    let status: { auth?: unknown; model?: unknown } = {};
    try { if (at >= 0) status = JSON.parse(ran.stdout.slice(at, ran.stdout.lastIndexOf("}") + 1)) as typeof status; } catch { /* not JSON: signed out */ }
    this.current = typeof status.model === "string" ? status.model : undefined;
    const auth = typeof status.auth === "string" ? status.auth : "missing";
    return auth === "missing" ? { signedIn: false } : { signedIn: true, label: `fx (${auth})` };
  }

  protected async models(cli: Cli): Promise<EngineModel[]> {
    const ran = await this.run(cli, ["models", "--json"], 30_000);
    const ids = (JSON.parse(ran.stdout.slice(ran.stdout.indexOf("{"))) as { ids?: unknown }).ids;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string").map((id) => ({ id, name: id, isDefault: id === this.current })) : [];
  }

  protected signIn(cli: Cli, method?: string): Promise<LoginFlow> {
    const way = ["vercel", "codex", "grok"].includes(method ?? "") ? method! : "vercel";
    return this.signInBy(cli, ["login", way], `fx login ${way}`);
  }

  protected logoutArgs() { return ["logout"]; }
}
