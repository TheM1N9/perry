import { resolve } from "node:path";
import { ACCESSES } from "../../convex/lib/commands";
import { updateOf, versionIn } from "../../convex/lib/engines";
import {
  ASSISTANT_MCP, CodexAppServer, TurnFailed, WINDOWS_SANDBOX, sandboxMode, sandboxPolicy, userInput,
  type ItemEvent, type RateLimitSnapshot, type RpcMessage, type SandboxMode, type TokenUsage as CodexUsage, type TokenUsageEvent, type TurnItem,
} from "../codex";
import {
  FULL_ACCESS_INSTRUCTIONS, isConfirmationRequest, optionOf, type Engine, type EngineAttachment, type EngineCapabilities, type EngineItem, type EngineRequest, type EngineStatus,
  type ItemStatus, type LoginFlow, type NamedSkill, type PlanLimits, type PlanWindow, type QuickTurn, type TokenUsage, type TurnHandle,
  type TurnInput, type TurnResult, type TurnSink, type ProviderAgentUpdate,
} from "../engine";
import { windowLabel } from "../../convex/lib/usage";
import { HOME, PATHS } from "../home";
import { forget, gave, givenTo, instructionsInFull, instructionsUpdate } from "../instructions";
import { describeMachine } from "../shell";
import { runCli } from "./process";

/**
 * Codex, over its app-server (runner/codex.ts), signed in with the owner's
 * ChatGPT plan. Everything that is Codex's own lives here: how Perry's access
 * becomes Codex's sandbox and approval policy, what its approval requests and
 * items look like, its quick turns, and its sign-in by device code.
 */

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Codex's tools, off for a quick turn: it answers from the text it is given
 * and has no reason to run, read, browse or delegate anything.
 */
const NO_TOOLS = Object.fromEntries([
  "shell_tool", "unified_exec", "apps", "plugins", "multi_agent", "image_generation", "computer_use", "browser_use",
].map((feature) => [`features.${feature}`, false]));

type ModelChoice = { model?: string; effort?: string };

/**
 * Which model a quick turn uses: the one the owner pinned for its purpose
 * (PERRY_REVIEW_MODEL, PERRY_TITLE_MODEL), else the quick tier's, which the
 * runner picks from what the subscription offers (convex/lib/routing.ts).
 */
const PINNED: Record<QuickTurn["purpose"], () => string | undefined> = {
  review: () => process.env.PERRY_REVIEW_MODEL,
  title: () => process.env.PERRY_TITLE_MODEL,
  suggestion: () => process.env.PERRY_SUGGESTION_MODEL,
  meeting: () => process.env.PERRY_MEETING_MODEL,
};

/** Codex's item statuses: CommandExecutionStatus, PatchApplyStatus, McpToolCallStatus. */
const STATUS: Record<string, ItemStatus> = { inProgress: "running", completed: "completed", failed: "failed", declined: "declined" };
const json = (value: unknown) => {
  try { return value === undefined || value === null ? undefined : JSON.stringify(value); }
  catch { return undefined; }
};

/**
 * A Codex ThreadItem as a canonical item. Messages are the reply itself, and
 * the owner's own, so they are not items; an unknown kind is kept as unknown.
 */
export function toItem(item: TurnItem, phase: "started" | "completed"): EngineItem | null {
  const done: ItemStatus = phase === "started" ? "running" : "completed";
  const status = (value: unknown) => STATUS[String(value)] ?? done;
  const base = { id: item.id, raw: item, ...(typeof item.durationMs === "number" ? { durationMs: item.durationMs } : {}) };
  switch (item.type) {
    case "collabAgentToolCall": {
      const states = item.agentsStates ?? {};
      const ids: string[] = [...new Set<string>([...(item.receiverThreadIds ?? []), ...Object.keys(states)])];
      const agents = ids.map((id) => {
        const state = states[id] ?? {};
        const status = state.status === "completed" ? "done" as const : state.status === "errored" || state.status === "notFound" ? "failed" as const
          : state.status === "shutdown" ? "cancelled" as const : "running" as const;
        return { id, status, ...(typeof state.message === "string" ? { text: state.message } : {}),
          ...(item.tool === "spawnAgent" && item.prompt ? { prompt: String(item.prompt), title: String(item.prompt).split(/[\n.!?]/)[0].slice(0, 80) } : {}),
          ...(typeof item.model === "string" ? { model: item.model } : {}) };
      });
      return { ...base, type: "unknown", title: "Agents", status: done, agents };
    }
    case "agentMessage":
    case "userMessage":
      return null;
    case "commandExecution":
      return {
        ...base,
        type: "command_execution",
        title: item.command ?? "",
        status: item.status === "completed" && typeof item.exitCode === "number" && item.exitCode !== 0 ? "failed" : status(item.status),
        input: `$ ${item.command}\ncwd: ${item.cwd}`,
        output: phase === "started" ? undefined
          : `${item.exitCode === null || item.exitCode === undefined ? "" : `exit ${item.exitCode}\n`}${item.aggregatedOutput ?? ""}`,
      };
    case "fileChange": {
      const changes = item.changes ?? [];
      return {
        ...base,
        type: "file_change",
        title: changes.map((change) => change.path).join(", ") || "file change",
        status: status(item.status),
        input: changes.map((change) => `${change.kind?.move_path ? `move to ${change.kind.move_path}` : change.kind?.type} ${change.path}`).join("\n"),
        output: changes.some((change) => change.diff) ? changes.map((change) => change.diff).join("\n") : undefined,
      };
    }
    case "mcpToolCall":
      return {
        ...base,
        type: "mcp_tool_call",
        title: item.server === ASSISTANT_MCP ? item.tool ?? "" : `${item.server}.${item.tool}`,
        status: status(item.status),
        input: json(item.arguments),
        output: item.error?.message ? String(item.error.message) : json(item.result && typeof item.result === "object" && "content" in item.result ? item.result.content : undefined),
      };
    case "dynamicToolCall":
      return {
        ...base,
        type: "dynamic_tool_call",
        title: item.namespace ? `${item.namespace}.${item.tool}` : item.tool ?? "",
        status: item.success === false ? "failed" : status(item.status),
        input: json(item.arguments),
        output: json(item.contentItems),
      };
    case "webSearch":
      return { ...base, type: "web_search", title: item.query || item.action?.url || "web search", status: done, input: item.query || undefined, output: json(item.action) };
    case "imageGeneration":
      // `result` is the image itself, in base64; the path is enough.
      return {
        ...base,
        type: "image_generation",
        title: "image generation",
        status: item.failure ? "failed" : done,
        input: item.revisedPrompt || undefined,
        output: item.failure ? json(item.failure) : item.savedPath || undefined,
      };
    case "reasoning":
      return { ...base, type: "reasoning", title: "reasoning", status: done, output: item.summary?.length ? item.summary.join("\n\n") : undefined };
    case "contextCompaction":
      return { ...base, type: "context_compaction", title: "context compaction", status: done };
    case "plan":
      return { ...base, type: "plan", title: "plan", status: done, output: typeof item.text === "string" ? item.text : undefined };
    default:
      return { ...base, type: "unknown", title: String(item.type ?? "item"), status: done };
  }
}

const usageOf = (last: CodexUsage): TokenUsage => ({
  inputTokens: last.inputTokens ?? 0,
  cachedInputTokens: last.cachedInputTokens ?? 0,
  ...(typeof last.cacheWriteInputTokens === "number" ? { cacheWriteTokens: last.cacheWriteInputTokens } : {}),
  outputTokens: last.outputTokens ?? 0,
  reasoningTokens: last.reasoningOutputTokens ?? 0,
  totalTokens: last.totalTokens ?? 0,
});

/**
 * The plan's limits as Perry's: each bucket's 5-hour (primary) and weekly
 * (secondary) windows. The "codex" bucket is the plan's own; another is a
 * model's, and says which.
 */
export function limitsOf(buckets: Map<string, RateLimitSnapshot>, at: number): PlanLimits {
  const windows: PlanWindow[] = [];
  for (const [id, bucket] of buckets) {
    const own = id === "codex" ? "" : ` (${bucket.limitName || bucket.normalModelSlug || id})`;
    for (const [which, window] of [["primary", bucket.primary], ["secondary", bucket.secondary]] as const) {
      if (!window) continue;
      windows.push({
        id: `${id}:${which}`,
        label: `${windowLabel(window.windowDurationMins)}${own}`,
        usedPercent: Math.max(0, Math.min(100, window.usedPercent)),
        ...(window.resetsAt ? { resetsAt: window.resetsAt * 1000 } : {}),
        ...(window.windowDurationMins ? { minutes: window.windowDurationMins } : {}),
      });
    }
  }
  const plan = planName(buckets.get("codex")?.planType ?? [...buckets.values()].find((bucket) => bucket.planType)?.planType);
  return { windows, ...(plan ? { plan } : {}), at };
}

/** A ChatGPT plan as ChatGPT names it now ("prolite" is Pro 100), as T3 Code does; one not listed reads as sent. */
function planName(plan?: string | null): string | undefined {
  if (!plan || plan === "unknown") return undefined;
  const names: Record<string, string> = {
    pro: "Pro 200", prolite: "Pro 100", promax: "Pro 500",
    self_serve_business_prolite: "Business Premium", team: "Business", business: "Business", self_serve_business_usage_based: "Business",
    enterprise: "Enterprise", ent26: "Enterprise", enterprise_cbp_automation: "Enterprise", enterprise_cbp_usage_based: "Enterprise", edu: "Edu", edu_plus: "Edu", edu_pro: "Edu",
  };
  return names[plan] ?? plan.replaceAll("_", " ");
}

/** A thread started before any chat asked for it; its id, or null if it failed to start. */
type Spare = { app: CodexAppServer; id: Promise<string | null> };
/** How many spare threads are kept: one per distinct way of starting a chat (a web chat, a job's, a phone's). */
const SPARES = 2;
/** How long the app-server runs with no turn, agent or look using it before it is ended (PERRY_CODEX_IDLE_MIN). */
const IDLE_MS = (Number(process.env.PERRY_CODEX_IDLE_MIN) || 5) * 60_000;
/** What a look at the status or the plan limits keeps it for, and how long its last status stands while it is stopped. */
const LOOK_KEEP_MS = 45_000;
const LOOK_EVERY_MS = 10 * 60_000;
/** How many chats' threads the app-server keeps loaded between their turns (PERRY_CODEX_LOADED). */
const LOADED_MAX = Math.max(1, Math.floor(Number(process.env.PERRY_CODEX_LOADED)) || 8);

export class CodexEngine implements Engine {
  readonly kind = "codex" as const;
  readonly label = "Codex";
  readonly capabilities: EngineCapabilities = {
    steer: "native",
    compaction: { type: "native" },
    approvals: true,
    // Seatbelt on macOS, bubblewrap on Linux, a restricted token on Windows (runner/codex.ts).
    sandbox: { win32: ACCESSES, darwin: ACCESSES, linux: ACCESSES },
    images: true,
    modelSwitchInSession: true,
    usage: "complete",
    quickTurns: true,
    // One app-server runs any number of threads' turns.
    concurrentTurns: true,
    // A skill named in a message goes as a `skill` item of its input.
    skills: true,
    // A guest turn: no shell, apps, plugins, images, computer or browser (NO_TOOLS), a read-only sandbox on an empty
    // folder, approvals never asked, no AGENTS.md, and every skill turned off for its thread (runTurn).
    guestLockdown: true,
  };

  private app: CodexAppServer | null = null;
  private agents = new Map<string, { app: CodexAppServer; sink: TurnSink; update: ProviderAgentUpdate; itemId?: string; text: string; flush?: ReturnType<typeof setTimeout>; timer: ReturnType<typeof setTimeout> }>();

  private finishAgent(id: string, update: Partial<ProviderAgentUpdate>) {
    const agent = this.agents.get(id);
    if (!agent) return;
    clearTimeout(agent.timer);
    if (agent.flush) clearTimeout(agent.flush);
    this.agents.delete(id);
    agent.sink.onAgents?.([{ ...agent.update, ...update, id, updatedAt: Date.now() }]);
  }

  private trackAgent(app: CodexAppServer, update: ProviderAgentUpdate, sink: TurnSink) {
    if (update.status !== "running") { this.finishAgent(update.id, update); return; }
    if (this.agents.has(update.id)) return;
    if (this.agents.size >= 100) this.finishAgent(this.agents.keys().next().value!, { status: "failed", text: "Agent progress is no longer available." });
    const timer = setTimeout(() => this.finishAgent(update.id, { status: "failed", text: "Agent progress stopped after an hour." }), 3_600_000);
    timer.unref();
    this.agents.set(update.id, { app, sink, update, text: update.text ?? "", timer });
  }

  private starting: Promise<CodexAppServer> | null = null;
  private lastAttempt = 0;
  /** Running chat turns by thread, and where their approval requests go. */
  private turns = new Map<string, { sink: TurnSink; cwd: string; turnId?: string; interrupted?: boolean }>();
  /** Threads quick turns started. Any request Codex makes from one is refused. */
  private quickThreads = new Set<string>();
  /** Threads started ahead of a new chat's first message, by what they were started with (takeSpare). */
  private spares = new Map<string, Spare>();
  /**
   * The chats' threads this app-server has loaded, by thread, with the
   * settings they were loaded with (the folder, approvals, sandbox and config,
   * Perry's tools and their chat grant among it) and the chat they are for: a
   * turn of one with the same settings starts on it as it is, without
   * unloading and resuming it, which would read it back in and start its MCP
   * servers again. Bounded by LOADED_MAX: the one idle longest is let go.
   */
  private loaded = new Map<string, { app: CodexAppServer; settings: string; chat?: string; grant?: string; at: number }>();

  /** `warn` says what the owner should know, such as skills that could not load. */
  constructor(private readonly warn: (line: string) => void = () => {}) {}

  /**
   * The app-server, started when first needed and again after it exits, at most every 30 seconds.
   * It is ended after IDLE_MS with nothing using it (keep). A `look` (the runner's 30-second probe of status and
   * limits) is not a use: one that starts it keeps it only LOOK_KEEP_MS, and one that finds it running changes nothing.
   */
  private ensure(look = false): Promise<CodexAppServer> {
    if (this.app && !this.app.closed) { if (!look) this.keep(IDLE_MS); return Promise.resolve(this.app); }
    if (this.starting) { if (!look) this.keep(IDLE_MS); return this.starting; }
    if (Date.now() - this.lastAttempt < 30_000) return Promise.reject(new Error("Codex app-server is unavailable. Retrying shortly."));
    this.lastAttempt = Date.now();
    this.starting = (async () => {
      const app = new CodexAppServer();
      try {
        await app.start();
        // A Codex without them ("unknown variant") is too old for Perry, which the runner says: it is
        // started only to tell its version, and takes no turns.
        await app.useSkills().catch((error) => { if (!/unknown variant/.test(message(error))) this.warn(`skills unavailable: ${message(error)}`); });
        app.on("serverRequest", (request: RpcMessage) => {
          void this.answer(app, request).catch((error) => app.rejectRequest(request.id, message(error)));
        });
        app.on("item/agentMessage/delta", (event: { threadId?: string; itemId?: string; delta?: string }) => {
          const agent = event.threadId ? this.agents.get(event.threadId) : undefined;
          if (!agent || agent.app !== app || !event.delta) return;
          agent.text = ((agent.itemId === event.itemId ? agent.text : "") + event.delta).slice(0, 100_000);
          agent.itemId = event.itemId;
          agent.flush ??= setTimeout(() => {
            agent.flush = undefined;
            if (this.agents.get(event.threadId!) === agent) agent.sink.onAgents?.([{ ...agent.update, text: agent.text, updatedAt: Date.now() }]);
          }, 160);
          agent.flush.unref();
        });
        // A spawned agent's own steps (its commands, searches, file changes) go on the turn that spawned it, tagged with
        // the agent, while that turn is going (its trace closes with it); the agent's messages are its text, above.
        const childStep = (phase: "started" | "completed") => (event: ItemEvent) => {
          const agent = event.threadId ? this.agents.get(event.threadId) : undefined;
          if (!agent || agent.app !== app) return;
          const normalized = toItem(event.item, phase);
          if (!normalized || normalized.agents?.length) return;
          const atMs = (phase === "started" ? event.startedAtMs : event.completedAtMs) ?? Date.now();
          agent.sink.onEvent?.({ type: "item", phase, item: { ...normalized, id: `${event.threadId}:${normalized.id}`, agent: event.threadId! }, atMs });
        };
        const childDone = childStep("completed");
        app.on("item/started", childStep("started"));
        app.on("item/completed", (event: ItemEvent) => {
          const agent = event.threadId ? this.agents.get(event.threadId) : undefined;
          if (agent?.app === app && event.item.type === "agentMessage" && typeof event.item.text === "string") agent.text = event.item.text;
          childDone(event);
        });
        app.on("turn/completed", (event: { threadId?: string; turn?: { status?: string; items?: TurnItem[] } }) => {
          const agent = event.threadId ? this.agents.get(event.threadId) : undefined;
          if (!agent || agent.app !== app) return;
          const text = event.turn?.items?.filter((item) => item.type === "agentMessage").at(-1)?.text;
          this.finishAgent(event.threadId!, { status: event.turn?.status === "failed" ? "failed" : event.turn?.status === "interrupted" ? "cancelled" : "done",
            text: typeof text === "string" ? text : agent.text });
        });
        app.on("closed", () => {
          for (const [id, agent] of this.agents) if (agent.app === app) this.finishAgent(id, { status: "failed", text: "Codex disconnected before the agent finished." });
          if (this.app === app) this.app = null;
        });
        this.app = app;
        this.keep(look ? LOOK_KEEP_MS : IDLE_MS);
        return app;
      } catch (error) {
        app.close();
        throw error;
      }
    })().finally(() => { this.starting = null; });
    return this.starting;
  }

  /** When the app-server is ended if nothing has used it by then, and the timer that does it. */
  private idleAt = 0;
  private idle?: ReturnType<typeof setTimeout>;
  /** Compactions running: each waits on the app-server without a turn of its own (turns). */
  private compacting = 0;
  /** The last status read, so a look at a stopped app-server does not start it to read the same again (status). */
  private looked: { at: number; status: EngineStatus } | null = null;

  private stopTimer() {
    clearTimeout(this.idle);
    this.idle = undefined;
    this.idleAt = 0;
  }

  /** Keep the app-server for at least `ms` more: a later, longer wait is never cut short by a shorter one. */
  private keep(ms: number) {
    const due = Date.now() + ms;
    if (this.idle && this.idleAt >= due) return;
    clearTimeout(this.idle);
    this.idleAt = due;
    this.idle = setTimeout(() => this.stopIdle(), ms);
    this.idle.unref?.();
  }

  /**
   * End the app-server (72 MB or more) once nothing has used it for a while: the next turn or look starts it,
   * and each chat's thread is resumed by its id, with the conversation kept. Codex itself unloads a thread
   * with no subscriber after thread_unload_delay_secs; this ends the process once there is none left to serve.
   */
  private stopIdle() {
    this.idle = undefined;
    this.idleAt = 0;
    const app = this.app;
    if (!app || app.closed) return;
    if (this.turns.size || this.agents.size || this.compacting || this.starting) { this.keep(IDLE_MS); return; }
    this.app = null;
    this.lastAttempt = 0;
    this.loaded.clear();
    for (const [key, spare] of this.spares) if (spare.app === app) this.spares.delete(key);
    app.close();
  }

  async status(restarted = false): Promise<EngineStatus> {
    // The runner looks every 30 seconds; a stopped app-server is not started again for each look.
    if (!this.app && !this.starting && this.looked && Date.now() - this.looked.at < LOOK_EVERY_MS) return this.looked.status;
    try {
      const app = await this.ensure(true);
      const account = await app.account();
      const signedIn = account.authMode === "chatgpt";
      const status: EngineStatus = {
        kind: "codex",
        installed: true,
        version: app.version,
        signedIn,
        auth: { type: account.authMode, label: signedIn ? "ChatGPT" : account.authMode, email: account.email, plan: planName(account.planType) },
        models: signedIn ? await app.models().catch(() => []) : [],
      };
      // Ended for a Codex that changed on disk: the one installed now is started and read instead, once.
      if (await this.followUpdates(app) && !restarted) {
        this.looked = null;
        return await this.status(true);
      }
      this.looked = { at: Date.now(), status };
      return status;
    } catch (error) {
      // An app-server that will not start still says its version, which may be why.
      const printed = await runCli({ command: "codex", args: [] }, ["--version"], 10_000).catch(() => null);
      const version = printed?.code === 0 ? versionIn(printed.stdout) : undefined;
      return { kind: "codex", installed: false, signedIn: false, auth: {}, models: [], error: message(error), ...(version ? { version } : {}) };
    }
  }

  /** When the Codex on PATH was last compared with the running app-server's. */
  private comparedAt = 0;

  /**
   * The app-server keeps running the Codex it was started with, so an update
   * would go unseen, and on Windows could not replace its files. One too old
   * for Perry takes no turns, so it is ended after each look, and the next
   * starts whatever is installed then. Any other is compared with the Codex on
   * PATH every five minutes, and started again between turns once it differs.
   */
  private async followUpdates(app: CodexAppServer): Promise<boolean> {
    if (this.turns.size || this.agents.size) return false;
    const tooOld = updateOf({ kind: "codex", version: app.version })?.need === "required";
    let changed = false;
    if (!tooOld && Date.now() - this.comparedAt > 5 * 60_000) {
      this.comparedAt = Date.now();
      const printed = await runCli({ command: "codex", args: [] }, ["--version"], 10_000).catch(() => null);
      const installed = printed?.code === 0 ? versionIn(printed.stdout) : undefined;
      changed = Boolean(installed && app.version && installed !== app.version);
    }
    if (!(tooOld || changed) || this.turns.size || this.agents.size || this.app !== app) return false;
    this.app = null;
    this.lastAttempt = 0;
    app.close();
    // Only a Codex that changed is worth reading again now; one too old is ended after every look as before.
    return changed;
  }

  /** The Codex on PATH changed: compared with the running app-server's at the next look, which starts it again if they differ. */
  forget(): void {
    this.looked = null;
    this.comparedAt = 0;
  }

  /** ChatGPT's device code: the owner opens a page, signs in and types the code. */
  async login(): Promise<LoginFlow> {
    this.looked = null;
    const app = await this.ensure();
    if ((await app.account()).authMode === "chatgpt") return { interaction: null, done: Promise.resolve(), cancel: () => {} };
    const login = await app.request<{ type?: string; loginId?: string; verificationUrl?: string; userCode?: string }>("account/login/start", { type: "chatgptDeviceCode" });
    if (login.type !== "chatgptDeviceCode" || !login.loginId || !login.verificationUrl || !login.userCode) {
      throw new Error("Codex did not return a device code.");
    }
    const loginId = login.loginId;
    return {
      interaction: { type: "deviceCode", verificationUrl: login.verificationUrl, userCode: login.userCode },
      done: app.waitForLogin(loginId),
      cancel: () => void app.request("account/login/cancel", { loginId }).catch(() => {}),
    };
  }

  async logout(): Promise<void> {
    this.looked = null;
    await (await this.ensure()).request("account/logout", {});
  }

  /**
   * The ChatGPT plan's limits. Codex sends updates of them as its turns run,
   * which keep the last read fresh; past a minute without one they are read
   * again. An API key has no plan limits.
   */
  async limits(fresh = false): Promise<PlanLimits | null> {
    const app = await this.ensure(true);
    if (fresh || Date.now() - app.rateLimitsAt > 60_000) {
      if ((await app.account()).authMode !== "chatgpt") return null;
      await app.readRateLimits();
    }
    return limitsOf(app.rateLimits, app.rateLimitsAt);
  }

  /**
   * A request from Codex, as one the runner answers: a command or file change
   * to approve, a permission grant, or a question from an MCP server. Perry's
   * own tools are answered here, and quick turns are never allowed to ask.
   */
  private async answer(app: CodexAppServer, request: RpcMessage) {
    const method = request.method ?? "";
    const params = request.params ?? {};
    const threadId = params.threadId ?? "";
    if (this.quickThreads.has(threadId)) {
      // The reviewer and chat names only answer; they never get to act or ask.
      app.rejectRequest(request.id, "This turn only answers.");
      return;
    }
    if (method === "mcpServer/elicitation/request" && params.serverName === ASSISTANT_MCP) {
      // Our own tools. Consequential actions are gated in chat, as on the gateway path.
      app.respond(request.id, { action: "accept", content: {}, _meta: null });
      return;
    }
    const tracked = this.turns.get(threadId);
    const turn = tracked && !tracked.interrupted && (!tracked.turnId || !params.turnId || tracked.turnId === params.turnId) ? tracked : undefined;
    if (method === "item/tool/requestUserInput") {
      if (!turn?.sink.onQuestions || params.questions?.some((question) => question.isSecret)) { app.rejectRequest(request.id, "This turn cannot collect that input. Use the supported sign-in flow for secrets."); return; }
      const answers = await turn.sink.onQuestions(String(params.itemId ?? request.id), (params.questions ?? []).map((question) => ({ ...question, options: question.options ?? [] })));
      app.respond(request.id, { answers: Object.fromEntries(Object.entries(answers ?? {}).map(([id, answers]) => [id, { answers }])) });
      return;
    }
    const decisions = [
      { id: "accept", kind: "accept" as const, label: "Allow once" },
      { id: "acceptForSession", kind: "acceptForSession" as const, label: "Allow for this session" },
      { id: "decline", kind: "decline" as const, label: "Decline" },
    ];
    let normalized: EngineRequest;
    let reply: (option: string) => void;
    if (method === "item/commandExecution/requestApproval") {
      normalized = {
        type: "exec_command_approval",
        detail: { command: params.command ?? "Codex command", cwd: params.cwd ?? undefined, reason: params.reason ?? undefined, proposedPrefix: params.proposedExecpolicyAmendment ?? undefined },
        options: decisions,
        raw: params,
      };
      reply = (option) => app.respond(request.id, { decision: option });
    } else if (method === "item/fileChange/requestApproval") {
      // Codex names only the item; its changes were kept from when it started.
      const cwd = turn?.cwd ?? process.cwd();
      normalized = {
        type: "file_change_approval",
        detail: {
          reason: params.reason ?? undefined,
          changes: app.changesFor(params.itemId).map((change) => ({ path: resolve(cwd, change.path), kind: change.kind?.type, diff: change.diff })),
        },
        options: decisions,
        raw: params,
      };
      reply = (option) => app.respond(request.id, { decision: option });
    } else if (method === "item/permissions/requestApproval") {
      normalized = {
        type: "permission_approval",
        detail: { cwd: params.cwd ?? undefined, reason: params.reason ?? undefined, permissionSummary: JSON.stringify(params.permissions ?? {}) },
        options: [
          { id: "turn", kind: "accept", label: "Allow for this turn" },
          { id: "session", kind: "acceptForSession", label: "Allow for this session" },
          { id: "none", kind: "decline", label: "Decline" },
        ],
        raw: params,
      };
      // A grant belongs only to the still-running turn; never keep it for a session.
      reply = (option) => {
        const active = turn && !turn.interrupted && this.turns.get(threadId) === turn && (!turn.turnId || !params.turnId || turn.turnId === params.turnId);
        app.respond(request.id, { permissions: active && option === "turn"
          ? { ...(params.permissions?.network ? { network: params.permissions.network } : {}), ...(params.permissions?.fileSystem ? { fileSystem: params.permissions.fileSystem } : {}) }
          : {}, scope: "turn" });
      };
    } else if (method === "mcpServer/elicitation/request") {
      if (tracked?.turnId && params.turnId && tracked.turnId !== params.turnId) {
        app.respond(request.id, { action: "cancel", content: null, _meta: null });
        return;
      }
      // Approve/Decline supplies consent, not arbitrary user data. Accept only
      // schemas for an empty confirmation; a form, URL or identity challenge
      // needs its own input flow and must never receive fabricated content.
      if (!isConfirmationRequest(params.mode, params.requestedSchema)) {
        app.rejectRequest(request.id, "This tool requires input or verification that Perry cannot collect yet. Confirmation-only tool requests are supported.");
        return;
      }
      normalized = {
        type: "tool_user_input",
        detail: { server: params.serverName, message: params.message },
        options: [{ id: "accept", kind: "accept", label: "Accept" }, { id: "decline", kind: "decline", label: "Decline" }],
        raw: params,
      };
      reply = (option) => {
        const active = turn && !turn.interrupted && this.turns.get(threadId) === turn && (!turn.turnId || !params.turnId || turn.turnId === params.turnId);
        const action = !tracked ? "decline" : !active ? "cancel" : option === "accept" ? "accept" : "decline";
        app.respond(request.id, { action, content: action === "accept" ? {} : null, _meta: null });
      };
    } else {
      app.rejectRequest(request.id, `Assistant does not support ${method}.`);
      return;
    }
    // A request from no running chat turn is declined: nobody would see it.
    reply(turn ? await turn.sink.onRequest(normalized) : optionOf(normalized, "decline"));
  }

  async runTurn(input: TurnInput, sink: TurnSink): Promise<TurnResult> {
    const { resumeCursor: threadId, instructions, history, recalled, prompt, cwd, model, effort, access, tools, attachments, skills } = input;
    const guest = input.guest || input.preparation;
    const app = await this.ensure();
    const broken = guest ? [] : await app.reloadSkills(cwd).catch(() => []);
    // A chat with someone else gets none of the skills Codex would find, Perry's or the owner's own (issue #163): Codex
    // loads one whose "$name" is in a message by itself, so each is turned off for the thread. Not knowing which
    // there are, the turn does not run.
    const hidden = guest ? await app.skillPaths(cwd).catch((error) => { throw new Error(`Could not list Codex's skills to keep them out of this chat: ${message(error)}`); }) : [];
    const machine = describeMachine();
    // The owner's OS and shell, so commands, paths and "open it" requests fit this machine.
    const home = [
      `Your own folder for files you make is ${input.projectId ? cwd : PATHS.files}. Organise it as you see fit, and use it unless the owner or the task calls for somewhere else.`,
      `Your skills folder is ${PATHS.skills}.`,
      ...(broken.length ? [`These skills failed to load, so they are not listed:\n${broken.map((line) => `- ${line}`).join("\n")}`] : []),
    ].join(" ") +
      `\n\nThis machine runs ${machine.os}, and your commands run in ${machine.shell}; write commands, paths and quoting for that, and open files or apps with ${machine.open}.`;
    /**
     * Supervised ("Ask"): the sandbox (PERRY_CODEX_SANDBOX, workspace-write by
     * default) and on-request approvals, which reach the owner through the
     * runner. Auto: no sandbox, and every command that is not plainly
     * read-only is asked about, which the runner has a reviewer answer
     * (approvals.ts). Full: the same, answered yes at once. Codex cannot
     * change a running turn's policy, so Full still asks: the runner answers
     * by the chat's access at that moment, and a chat put back on Ask or Auto
     * mid-turn is asked or reviewed from its next command.
     */
    const full = access === "full";
    // Auto has no sandbox either: the gate is the reviewer, which Codex's "untrusted" policy sends
    // every command that is not plainly read-only to (approvals.ts, review.ts). A sandbox would
    // only make commands fail quietly, since Codex does not reliably ask to leave it.
    const auto = access === "auto";
    const sandboxed = full ? `\n\n${FULL_ACCESS_INSTRUCTIONS}` : auto
      ? "\n\nEach command you run is checked by a reviewer first: routine ones go ahead, and risky ones wait for the owner. If one is declined, say what you wanted to do and why, and do not work around it."
      // Sandboxed, Codex tends to give up when a command is blocked (no network, a folder outside
      // the workspace) rather than ask; the owner's access setting is what should decide, so it asks.
      : "\n\nYour commands run in a sandbox: no network, and writes only in the working folder and your own folders. " +
        "A command that fails with a network, connection or permission error was blocked by the sandbox. When the task needs it, " +
        "do not report the failure or work around it: run the same command again with sandbox_permissions \"require_escalated\" " +
        "and a one-line justification, and the owner is asked. Ask this way only for what the task needs.";
    // What the thread is to follow; a fresh one also gets the chat so far, once.
    // A chat with someone else is told nothing of this machine, and has nothing to run on it.
    const place = guest ? "## This chat\n\nYou have no shell, files or computer in this chat: only your own tools and web search." : `## This computer\n\n${home}${sandboxed}`;
    const current = `${instructions}\n\n${place}`;
    const fullInstructions = history ? `${current}\n\nEarlier chat history (context, not a new user request):\n${history}` : current;
    const policy = guest ? "never" : full || auto ? "untrusted" : "on-request";
    const sandbox: SandboxMode = guest ? "read-only" : full || auto ? "danger-full-access" : sandboxMode();
    // Perry's own tools (convex/mcp.ts): memory, connected accounts, the web, jobs, tasks and the rest. Codex takes them over HTTP.
    const config = {
      ...(tools ? {
        [`mcp_servers.${ASSISTANT_MCP}`]: {
          url: tools.http.url,
          http_headers: tools.http.headers,
          default_tools_approval_mode: "approve",
          // Long enough for a browser step to wait for the owner's yes (approvals.APPROVAL_TTL_MS).
          tool_timeout_sec: 660,
        },
      } : {}),
      ...WINDOWS_SANDBOX,
      // The Codex desktop app's own browser works only inside that app. Where it is installed, Codex
      // reaches for it instead of Perry's `browser`, finds no browser, and tells the owner there is none.
      // Naming a plugin that is not installed does nothing. Its computer use for other apps stays.
      "plugins.browser@openai-bundled.enabled": false,
      "plugins.unified-computer-use@openai-bundled.enabled": false,
      // A chat with someone else: no shell, apps, plugins, images or computer, no AGENTS.md from anywhere, and no skills.
      ...(guest ? { ...NO_TOOLS, "tools.view_image": false, project_doc_max_bytes: 0, "skills.config": hidden.map((path) => ({ path, enabled: false })) } : {}),
    };
    const start = { cwd, approvalPolicy: policy, sandbox, config, developerInstructions: fullInstructions, serviceName: "perry" };
    // What a thread is loaded with and keeps while loaded: one loaded with the same is used again as it is.
    const settings = JSON.stringify({ cwd, policy, sandbox, config });
    const held = threadId ? this.loaded.get(threadId) : undefined;
    const rejoin = Boolean(threadId && !guest && held?.app === app && !app.closed && held.settings === settings);
    if (threadId && !rejoin) this.loaded.delete(threadId);
    const spare = threadId ? null : await this.takeSpare(app, start);
    let thread: { thread?: { id?: string } };
    try {
      if (rejoin) thread = { thread: { id: threadId } };
      else if (threadId && tools) await app.request("thread/unsubscribe", { threadId }, 30_000).catch(error => {
        if (!/not found|not loaded|no active|unknown thread/i.test(message(error))) throw error;
      });
      if (!rejoin) thread = threadId
        ? await app.request("thread/resume", { threadId, cwd, approvalPolicy: policy, sandbox, config, developerInstructions: fullInstructions }, 30_000)
        : spare ? { thread: { id: spare } } : await app.request("thread/start", start, 30_000);
    } catch (error) {
      if (!threadId || !/not found|does not exist|no rollout|archived/i.test(message(error))) throw error;
      return this.runTurn({ ...input, resumeCursor: undefined, history: await sink.onHistory?.() ?? history }, { ...sink, onSession: cursor => sink.onSession(cursor, threadId) });
    }
    const id = thread!.thread?.id;
    if (!id) throw new Error("Codex did not return a thread ID.");
    if (!threadId) await sink.onSession(id);
    if (!guest) this.hold(app, id, { settings, chat: tools?.chat, grant: tools?.grant });
    const untold = threadId ? await this.updateInstructions(app, id, current) : null;
    if (!threadId) gave(id, current);
    // The next new chat is most likely started the same way (the same instructions, access and folder): have its thread ready.
    if (!threadId && !history && !tools) this.keepSpare(app, start);
    // What changed that could not go into the thread's history on its own goes ahead of the message instead.
    const turnInput = [
      ...(untold ? [{ type: "text", text: `<perry-instructions>\n${untold}\n</perry-instructions>`, text_elements: [] }] : []),
      ...userInput(prompt, attachments, recalled, skills),
    ];
    // Deltas can arrive before turn/start answers, so match them by thread.
    const written = new Map<string, string>();
    let latest = "";
    const onDelta = (event: { threadId?: string; itemId?: string; delta?: string }) => {
      if (event.threadId !== id || !event.itemId || !event.delta) return;
      latest = (written.get(event.itemId) ?? "") + event.delta;
      written.set(event.itemId, latest);
      sink.onEvent?.({ type: "text", stream: "assistant", itemId: event.itemId, delta: event.delta, text: latest });
    };
    // Items and usage carry the turn's id, which is known only once turn/start
    // answers; anything of this thread that comes earlier waits until then.
    let turnId: string | undefined;
    const early: Array<() => void> = [];
    const ofTurn = <T extends { threadId?: string; turnId?: string }>(handle: (event: T) => void) => {
      const listener = (event: T) => {
        if (event?.threadId !== id) return;
        if (!turnId) early.push(() => listener(event));
        else if (event.turnId === turnId) handle(event);
      };
      return listener;
    };
    const item = (phase: "started" | "completed") => ofTurn((event: ItemEvent) => {
      const atMs = (phase === "started" ? event.startedAtMs : event.completedAtMs) ?? Date.now();
      if (phase === "completed" && event.item.type === "agentMessage" && event.item.phase === "commentary" && typeof event.item.text === "string") {
        sink.onEvent?.({ type: "progress", itemId: event.item.id, text: event.item.text, atMs });
      }
      const normalized = toItem(event.item, phase);
      for (const agent of normalized?.agents ?? []) this.trackAgent(app, agent, sink);
      if (normalized) sink.onEvent?.({ type: "item", phase, item: normalized, atMs });
    });
    const onItemStarted = item("started");
    const onItemCompleted = item("completed");
    const onTokens = ofTurn((event: TokenUsageEvent) => {
      if (event.tokenUsage?.last) sink.onEvent?.({ type: "usage", state: "complete", usage: usageOf(event.tokenUsage.last), ...(event.tokenUsage.modelContextWindow ? { contextWindow: event.tokenUsage.modelContextWindow } : {}) });
    });
    const onPlan = ofTurn((event: { threadId?: string; turnId?: string; plan: Array<{ step: string; status: string }> }) => {
      const output = event.plan.map((step) => `- [${step.status === "completed" ? "x" : step.status === "inProgress" ? "~" : " "}] ${step.step}`).join("\n");
      sink.onEvent?.({ type: "item", phase: "updated", atMs: Date.now(), item: { id: `${event.turnId}:plan`, type: "plan", title: "Plan", status: "running", output, raw: event } });
    });
    app.on("item/agentMessage/delta", onDelta);
    app.on("item/started", onItemStarted);
    app.on("item/completed", onItemCompleted);
    app.on("thread/tokenUsage/updated", onTokens);
    app.on("turn/plan/updated", onPlan);
    const running: { sink: TurnSink; cwd: string; turnId?: string; interrupted?: boolean } = { sink, cwd };
    this.turns.set(id, running);
    try {
      // turn/start's overrides hold "for this turn and subsequent turns", and
      // thread/resume of a thread this app-server still has loaded just rejoins
      // it, so every turn states its access and effort: a chat switched mid-way
      // takes the new ones, and nothing lingers from an earlier turn.
      const started = await app.request<{ turn?: { id?: string } }>("turn/start", {
        threadId: id,
        input: turnInput,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        cwd,
        approvalPolicy: policy,
        sandboxPolicy: sandboxPolicy(sandbox, guest || input.projectId ? [cwd] : [cwd, PATHS.files, PATHS.skills]),
      }, 30_000).catch((error) => {
        // Let go by Codex since (it was not, by Perry): resumed, as before it was kept.
        if (rejoin && /not found|not loaded|no active|unknown thread/i.test(message(error))) return null;
        throw error;
      });
      if (started === null) {
        this.loaded.delete(id);
        return await this.runTurn(input, sink);
      }
      if (!started.turn?.id) throw new Error("Codex did not start a turn.");
      turnId = started.turn.id;
      running.turnId = turnId;
      // Taken with the message, the change is in the thread's history now.
      if (untold) gave(id, current);
      for (const replay of early.splice(0)) replay();
      sink.onStarted?.({ cursor: id, turnId });
      try {
        // No timeout of its own: the runner's watchdog keeps the time.
        const { text, images, interrupted, compacted } = await app.waitForTurn(turnId, 0);
        if (compacted) forget(id);
        // A stopped turn may not have finished its message; the streamed text is the best record of it.
        return { state: interrupted ? "interrupted" : "completed", cursor: id, text: text || (interrupted ? latest : ""), images, ...(compacted ? { compacted } : {}) };
      } catch (error) {
        if (!(error instanceof TurnFailed)) throw error;
        if (error.partial.compacted) forget(id);
        return { state: "failed", cursor: id, text: error.partial.text || latest, images: error.partial.images, ...(error.partial.compacted ? { compacted: true } : {}), error: error.message };
      }
    } finally {
      this.turns.delete(id);
      this.keep(IDLE_MS);
      // A thread Codex still has loaded keeps the skills it was resumed with, so a skill added since would be
      // found in a chat with someone else: its thread is let go after each turn, and resumed afresh with the next.
      if (guest) void app.request("thread/unsubscribe", { threadId: id }).catch(() => {});
      else if (this.loaded.has(id)) this.loaded.get(id)!.at = Date.now();
      app.off("item/agentMessage/delta", onDelta);
      app.off("item/started", onItemStarted);
      app.off("item/completed", onItemCompleted);
      app.off("thread/tokenUsage/updated", onTokens);
      app.off("turn/plan/updated", onPlan);
    }
  }

  /**
   * Codex reads the message at its next step and carries on in the same turn.
   * Fails with "no active turn to steer" once the turn has ended, and when the
   * turn is no longer the active one.
   */
  async steer(handle: TurnHandle, steer: { prompt: string; attachments: EngineAttachment[]; skills?: NamedSkill[] }): Promise<void> {
    await (await this.ensure()).steer(handle.cursor, handle.turnId, steer.prompt, steer.attachments, steer.skills);
  }

  async interrupt(handle: TurnHandle): Promise<void> {
    const turn = this.turns.get(handle.cursor);
    if (turn?.turnId === handle.turnId) turn.interrupted = true;
    if (this.app && !this.app.closed) await this.app.interrupt(handle.cursor, handle.turnId);
  }

  async compact(cursor: string, cwd: string): Promise<void> {
    const app = await this.ensure();
    this.compacting += 1;
    try {
      await app.compact(cursor, cwd);
    } finally {
      this.compacting -= 1;
      this.keep(IDLE_MS);
      // Compacting loads the thread with none of its turn's settings; let go, the next turn resumes it with its own
      // (a chat with someone else keeps its lockdown and no skills, issue #163).
      await app.request("thread/unsubscribe", { threadId: cursor }).catch(() => {});
      this.loaded.delete(cursor);
    }
    forget(cursor);
  }

  /** One ephemeral, read-only Codex turn with no tools, on a model picked for its purpose. */
  async quickTurn(turn: QuickTurn): Promise<{ text: string; model?: string }> {
    const started = Date.now();
    const left = () => Math.max(1, turn.timeoutMs - (Date.now() - started));
    const app = await this.ensure();
    const pinned = PINNED[turn.purpose]();
    const choice: ModelChoice = pinned ? { model: pinned } : { model: turn.model, effort: turn.effort };
    let running: TurnHandle | undefined;
    try {
      const thread = await app.request<{ thread?: { id?: string } }>("thread/start", {
        cwd: HOME,
        approvalPolicy: "never",
        sandbox: "read-only",
        ephemeral: true,
        baseInstructions: turn.instructions,
        config: { ...WINDOWS_SANDBOX, ...NO_TOOLS },
        serviceName: "perry",
      }, left());
      const threadId = thread.thread?.id;
      if (!threadId) throw new Error("Codex did not return a thread ID.");
      this.quickThreads.add(threadId);
      const begun = await app.request<{ turn?: { id?: string } }>("turn/start", {
        threadId,
        input: [{ type: "text", text: turn.text }],
        ...(choice.model ? { model: choice.model } : {}),
        ...(choice.effort ? { effort: choice.effort } : {}),
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        ...(turn.outputSchema ? { outputSchema: turn.outputSchema } : {}),
      }, left());
      if (!begun.turn?.id) throw new Error("Codex did not start the turn.");
      running = { cursor: threadId, turnId: begun.turn.id };
      return { text: (await app.waitForTurn(begun.turn.id, left())).text, model: choice.model };
    } catch (error) {
      // Stop a turn that ran out of time, so it does not keep using the subscription.
      if (running) void app.interrupt(running.cursor, running.turnId).catch(() => {});
      throw Object.assign(error instanceof Error ? error : new Error(message(error)), { model: choice.model });
    }
  }

  /**
   * A new Codex thread spends two seconds or more getting ready (its MCP
   * servers, its tools, its environment) before it takes the first message,
   * and does that in the background once started. So a thread is started
   * ahead of the next new chat, with what the last new chat was started with,
   * and taken when a new chat's first message matches it exactly. A thread
   * keeps the instructions it started with (convex/brain.ts prepareTurn keeps
   * what changes per turn out of them), and one with no turns is never saved,
   * so a spare that is not taken leaves nothing behind.
   */
  private async takeSpare(app: CodexAppServer, start: object): Promise<string | null> {
    const key = JSON.stringify(start);
    const spare = this.spares.get(key);
    if (!spare) return null;
    this.spares.delete(key);
    if (spare.app !== app || app.closed) return null;
    return await spare.id;
  }

  private keepSpare(app: CodexAppServer, start: object) {
    const key = JSON.stringify(start);
    if (this.spares.has(key)) return;
    for (const [old, spare] of [...this.spares].slice(0, Math.max(0, this.spares.size - SPARES + 1))) {
      this.spares.delete(old);
      if (spare.app === app && !app.closed) void spare.id.then((id) => id && app.request("thread/unsubscribe", { threadId: id })).catch(() => {});
    }
    const id = app.request<{ thread?: { id?: string } }>("thread/start", start, 30_000).then((thread) => thread.thread?.id ?? null, () => null);
    this.spares.set(key, { app, id });
  }

  /**
   * A thread keeps the instructions it started with: Codex saves them in its
   * history and ignores new ones on thread/resume, even from another
   * app-server. So what changed since it was last told (the owner's profile,
   * USER.md, the chat's access) goes into its history as a developer message
   * of its own before the turn, where it stays. A thread from before Perry
   * kept track is told all of its instructions, once.
   *
   * When Codex will not take it (a CLI without thread/inject_items, a hiccup),
   * the update is returned, for the turn to carry ahead of the message: the
   * reply follows the current instructions either way, and the chat is not
   * held up by it.
   */
  private async updateInstructions(app: CodexAppServer, thread: string, current: string): Promise<string | null> {
    const before = givenTo(thread);
    const update = before === undefined ? instructionsInFull(current) : instructionsUpdate(before, current);
    if (!update) return null;
    try {
      await app.request("thread/inject_items", { threadId: thread, items: [{ type: "message", role: "developer", content: [{ type: "input_text", text: update }] }] }, 30_000);
      gave(thread, current);
      return null;
    } catch (error) {
      this.warn(`could not tell a Codex thread its instructions changed on their own, so they go with the message: ${message(error)}`);
      return update;
    }
  }

  /** Keep a chat's thread as loaded with these settings; past LOADED_MAX, the one idle longest is let go. */
  private hold(app: CodexAppServer, thread: string, held: { settings: string; chat?: string; grant?: string }) {
    for (const [id, other] of this.loaded) if (other.app !== app || other.app.closed) this.loaded.delete(id);
    this.loaded.set(thread, { app, ...held, at: Date.now() });
    const idle = [...this.loaded].filter(([id]) => id !== thread && !this.turns.has(id)).sort((a, b) => a[1].at - b[1].at);
    while (this.loaded.size > LOADED_MAX && idle.length) this.letGo(idle.shift()![0]);
  }

  private letGo(thread: string) {
    const held = this.loaded.get(thread);
    this.loaded.delete(thread);
    if (held && !held.app.closed) void held.app.request("thread/unsubscribe", { threadId: thread }).catch(() => {});
  }

  /** The chats' loaded threads, with the grant each one's tools were given: the runner claims the chat's next turn with it. */
  warm(): Array<{ chat: string; cursor: string; grant: string }> {
    return [...this.loaded].flatMap(([cursor, held]) => held.app === this.app && !held.app.closed && held.chat && held.grant ? [{ chat: held.chat, cursor, grant: held.grant }] : []);
  }

  /** Let go of the loaded thread of each chat that is gone; one running a turn goes on. */
  closeWarm(keep: (cursor: string) => boolean): void {
    for (const thread of [...this.loaded.keys()]) if (!keep(thread) && !this.turns.has(thread)) this.letGo(thread);
  }

  kill(): void {
    this.stopTimer();
    this.loaded.clear();
    this.app?.close("SIGKILL");
  }

  /** Codex is run as `codex` from PATH. */
  where(): string {
    return "codex";
  }

  /** The app-server holds the old Codex's files open: it is ended, and the next look starts the one installed then, at once. */
  reload(): void {
    const app = this.app;
    this.stopTimer();
    this.looked = null;
    this.app = null;
    this.loaded.clear();
    this.lastAttempt = 0;
    this.comparedAt = 0;
    app?.close("SIGKILL");
  }
}
