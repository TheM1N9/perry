import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ACCESSES } from "../../convex/lib/commands";
import type { LoginFlow } from "../engine";
import { engineDir } from "../home";
import { CliAcpEngine, type Account, type Cli } from "./cli-acp";

type Method = "gemini-api-key" | "oauth-personal";

/**
 * Google's Gemini CLI (`gemini`, npm @google/gemini-cli) over ACP (`gemini
 * --acp`), as T3 Code's ACP registry provider drives it. Two ways in, as for
 * Antigravity:
 *   - A Gemini API key, saved in Settings → Engines and given to the agent as
 *     GEMINI_API_KEY in its environment only (`gemini-api-key`).
 *   - Signing in with Google (`oauth-personal`): the agent opens Google's page
 *     in a browser on this computer and keeps the sign-in itself.
 * The way the owner picked is kept in ~/.perry/engines/gemini/state.json and
 * authenticated with each time the agent starts.
 *
 * It loads sessions and takes Perry's tools over HTTP. Its modes: default
 * (asks), autoEdit, and yolo, which only a Full access chat gets.
 */
export class GeminiEngine extends CliAcpEngine {
  constructor(warn?: (line: string) => void, private readonly secret: (name: string) => Promise<string | undefined> = async () => process.env.GEMINI_API_KEY) {
    super({
      kind: "gemini", label: "Gemini CLI", names: ["gemini"], acpArgs: ["--acp"],
      capabilities: {
        steer: "queue", compaction: { type: "slash-command", command: "/compress" }, approvals: true,
        sandbox: { win32: ACCESSES, darwin: ACCESSES, linux: ACCESSES },
        images: true, modelSwitchInSession: true, usage: "partial", quickTurns: false,
      },
      authMethods: [],
      modes: { supervised: ["default"], auto: ["autoEdit", "auto_edit", "default"], full: ["yolo"] },
      toolsVia: "auto",
      authMs: 300_000,
      methods: [{ id: "gemini-api-key", label: "Use Gemini API key" }, { id: "oauth-personal", label: "Sign in with Google" }],
    }, warn);
  }

  private get statePath() { return join(engineDir("gemini"), "state.json"); }
  private method(): Method | undefined {
    try { return (JSON.parse(readFileSync(this.statePath, "utf8")) as { method?: Method }).method; } catch { return undefined; }
  }
  private save(method: Method | undefined) {
    mkdirSync(engineDir("gemini"), { recursive: true });
    writeFileSync(this.statePath, JSON.stringify(method ? { method } : {}));
  }

  protected authMethods(): string[] {
    const method = this.method();
    return method ? [method] : [];
  }

  protected async launchEnv(): Promise<Record<string, string>> {
    if (this.method() !== "gemini-api-key") return {};
    const key = await this.secret("GEMINI_API_KEY");
    if (!key) throw new Error("Gemini CLI needs your Gemini API key: save it in Settings → Engines.");
    return { GEMINI_API_KEY: key };
  }

  protected async account(): Promise<Account> {
    const method = this.method();
    // A key the agent turned away (a revoked one) stays signed out until a sign-in from Settings takes.
    if (method === "gemini-api-key") return this.seen() !== false && (await this.secret("GEMINI_API_KEY").catch(() => undefined)) ? { signedIn: true, label: "Gemini API key" } : { signedIn: false };
    if (method === "oauth-personal") return { signedIn: this.seen() === true, label: "Google account" };
    return { signedIn: false };
  }

  /** The way in the owner picked: starting the agent authenticates with it (a key, or Google's page in a browser here). */
  protected async signIn(_cli: Cli, method?: string): Promise<LoginFlow> {
    const way: Method = method === "oauth-personal" ? "oauth-personal" : "gemini-api-key";
    if (way === "gemini-api-key" && !await this.secret("GEMINI_API_KEY")) {
      throw new Error("Save your Gemini API key in Settings → Engines first (from aistudio.google.com/apikey), then try again");
    }
    const before = this.method();
    this.save(way);
    const done = (async () => {
      try {
        await this.ensure();
      } catch (error) {
        this.kill();
        this.save(before);
        throw error;
      }
    })();
    const message = way === "oauth-personal" ? "Google's sign-in page opens in a browser on this computer: sign in there. This page updates by itself." : "Perry is checking your Gemini API key. This page updates by itself.";
    return { interaction: { type: "credentials", message }, done, cancel: () => this.kill() };
  }

  /** Google's sign-in is the agent's to forget; the key stays in Settings. Either way Perry stops using it. */
  async logout(): Promise<void> {
    // Only an agent already running is asked: starting one would sign in again first.
    if (this.method() === "oauth-personal" && this.running) {
      const conn = await this.ensure().catch(() => null);
      if (conn?.init.agentCapabilities?.auth?.logout) await conn.agent.request("logout", {}).catch(() => {});
    }
    this.kill();
    this.save(undefined);
    this.onSignIn(false);
  }
}
