import { randomUUID } from "node:crypto";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Writable, type Readable } from "node:stream";
// The unstable build of the same v1 protocol: only it has a reply's token usage (PromptResponse.usage).
import {
  client, ndJsonStream, PROTOCOL_VERSION,
  type ClientConnection, type ClientContext, type ContentBlock, type InitializeResponse, type McpServer, type PermissionOption,
  type PromptResponse, type RequestPermissionRequest, type RequestPermissionResponse, type SessionConfigOption,
  type SessionModeState, type SessionNotification, type SessionUpdate, type ToolCall,
} from "@agentclientprotocol/sdk/unstable";
import {
  type Access, type Engine, type EngineAttachment, type EngineCapabilities, type EngineItem, type EngineKind, type EngineModel,
  type EngineRequest, type EngineStatus, type ItemStatus, type ItemType, type LoginFlow, type PerryTools, type QuickTurn, type RequestOption,
  type TokenUsage, type TurnHandle, type TurnInput, type TurnResult, type TurnSink, type TurnState, FULL_ACCESS_INSTRUCTIONS, toolsOfChat,
} from "../engine";
import { LIVE_AUDIO_FILE } from "../../lib/voice-note";
import { HOME, PATHS } from "../home";
import { describeMachine } from "../shell";
import { acpForget, acpGave, acpGiven, instructionsUpdate } from "../instructions";
import { killTree, spawnEngine } from "./process";

/**
 * Engines that speak the Agent Client Protocol (ACP, v1): a coding agent's own
 * CLI started as `<cli> acp` or the like, driven over stdio with the official
 * SDK (@agentclientprotocol/sdk). Grok Build, Antigravity and the CLIs of
 * runner/engines/cli-acp.ts each extend AcpEngine with how to start their
 * agent, what their modes are called,
 * and their own status, sign-in and sign-out, which ACP does not cover without
 * starting a session.
 *
 * One agent process per engine, started on first use and kept, since some
 * take many seconds to start (Antigravity). Its sessions stay loaded in it; a
 * chat's session is resumed from its id with session/resume, or session/load
 * where only that is offered (which replays the whole history as updates: they
 * are dropped, and the prompt waits until the replay goes quiet). A session the
 * agent lost is replaced by a new one (sink.onSession(new, old)).
 *
 * How a turn maps:
 *   - Perry's access is a session mode per agent (`modes`), and at Full access
 *     any permission the agent still asks for is answered "allow once" here.
 *   - The model and reasoning effort are session config options of category
 *     "model" and "thought_level", set before each prompt when they differ.
 *   - Instructions and the chat's history go into the session's first prompt,
 *     as ACP has no system prompt, ahead of the recalled memory and the message.
 *   - session/update becomes text, reasoning, items and usage; a tool's ACP
 *     `kind` says which item it is (execute is a command, edit/delete/move a
 *     file change, fetch a web search; read/search/think/other stay tool calls).
 *   - session/request_permission goes to the runner with the agent's own
 *     option ids; the answer is that exact id. "Allow always" is never chosen.
 *   - Stop is session/cancel. An agent that ignores it, or goes quiet in the
 *     middle of a reply, is ended (asked first, then made to) and resumed with
 *     its session on the next turn.
 *   - The client offers no file system or terminal of its own: agents use theirs.
 */

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const json = (value: unknown) => {
  try { return value === undefined || value === null ? undefined : JSON.stringify(value); }
  catch { return undefined; }
};
/** A promise that gives up after `ms`, saying what it waited for. */
function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error(`${what} did not answer in ${Math.round(ms / 1000)}s.`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * JSON-RPC lines off the agent's stdout, each whole, none past `maxBytes`. A
 * session/load replays a whole session, and a long one can put tens of
 * megabytes on a line (T3 Code's client fell over at 16 MiB): such a line is
 * dropped and noted, rather than held without limit or allowed to end the
 * connection. Replays are dropped anyway, and a dropped answer times out.
 */
export function cappedLines(input: Readable, maxBytes: number, onDrop: (bytes: number) => void, onText: (line: string) => void = () => {}): ReadableStream<Uint8Array> {
  // A line that is not JSON (Antigravity prints its sign-in link on stdout) goes aside, not to the JSON-RPC parser.
  const pass = (controller: ReadableStreamDefaultController<Uint8Array>, line: Buffer) => {
    const first = line.find((byte) => byte !== 32 && byte !== 9 && byte !== 13 && byte !== 10);
    if (first === undefined) return;
    if (first === 123 || first === 91) controller.enqueue(new Uint8Array(line));
    else onText(line.toString("utf8").trim());
  };
  let parts: Buffer[] = [];
  let length = 0;
  let dropping = false;
  let dropped = 0;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      input.on("data", (chunk: Buffer) => {
        let start = 0;
        while (start < chunk.length) {
          const newline = chunk.indexOf(10, start);
          const end = newline === -1 ? chunk.length : newline + 1;
          const piece = chunk.subarray(start, end);
          start = end;
          if (dropping) dropped += piece.length;
          else if (length + piece.length > maxBytes) {
            dropping = true;
            dropped = length + piece.length;
            parts = [];
            length = 0;
          } else {
            parts.push(piece);
            length += piece.length;
          }
          if (newline === -1) continue;
          if (dropping) onDrop(dropped);
          else pass(controller, Buffer.concat(parts, length));
          parts = [];
          length = 0;
          dropping = false;
          dropped = 0;
        }
      });
      input.on("end", () => {
        if (!dropping && length) pass(controller, Buffer.concat(parts, length));
        try { controller.close(); } catch { /* already closed or errored */ }
      });
      input.on("error", (error) => { try { controller.error(error); } catch { /* already closed */ } });
    },
  });
}

/**
 * What starts the agent's ACP server. `cwd` is where it starts (Antigravity
 * runs from its own folder). `env` adds to the runner's environment, or with
 * `fullEnv` is all of it, for an agent that must not see some of the owner's
 * variables (Antigravity).
 */
export type AcpLaunch = { command: string; args: string[]; env?: Record<string, string>; cwd?: string; fullEnv?: boolean };

/** How Perry's own tools (its MCP server) reach the agent's sessions. */
export type ToolsVia =
  /** Over HTTP when the agent says it takes HTTP servers, else through runner/mcp-bridge.ts. */
  | "auto"
  /** Always through the stdio bridge. */
  | "stdio"
  /** Not in session/new at all: the engine puts them where the agent reads them (Cursor's .cursor/mcp.json). */
  | "none";

export type AcpOptions = {
  kind: EngineKind;
  label: string;
  /** All but guestLockdown, which no ACP agent has (AcpEngine). */
  capabilities: Omit<EngineCapabilities, "guestLockdown">;
  /** Authentication methods to try in this order before the first session; ones the agent does not offer are skipped. */
  authMethods: string[];
  /** Session modes for each access, most wanted first. None found leaves the agent's own. */
  modes: Record<Access, string[]>;
  toolsVia: ToolsVia;
  /** How long starting the agent and its initialize may take. */
  startupMs?: number;
  /** A reply that sends nothing for this long, and waits on nobody, is stopped. PERRY_ACP_IDLE_MS changes it. */
  idleMs?: number;
  /** After a cancel, how long before the agent is ended. */
  cancelGraceMs?: number;
  /** How quiet a session/load replay must go before the prompt, and the most to wait for it. */
  replayQuietMs?: number;
  replayMaxMs?: number;
  /** A session/update line past this is dropped (cappedLines). PERRY_ACP_MAX_LINE_MB changes it. */
  maxLineBytes?: number;
  /** `_meta` for session/new, load and resume: an agent's own switches (Grok Build's yoloMode). */
  sessionMeta?: Record<string, unknown>;
  /** How long `authenticate` may take: a sign-in in a browser takes minutes. */
  authMs?: number;
  /**
   * For an agent that may answer end_turn before it has said anything and
   * send the reply after (Antigravity): how long such a turn waits for it. 0
   * ends the turn at end_turn, as ACP says.
   */
  lateReplyMs?: number;
  /**
   * The config option that is the agent's mode, when it is not called `mode`
   * (Kiro's `autopilot`). A yes-or-no option takes "on" or "off" in `modes`.
   */
  modeOptionId?: string;
  /** The first mode write of a session goes out even when it already reads as wanted (fx keeps its last mode across sessions). */
  forceFirstModeWrite?: boolean;
  /** The model is set even when the session's list does not name it (fx and Kiro list some models only from their CLI). */
  allowUnlistedModel?: boolean;
  /**
   * How a message sent mid-reply reaches the running turn: a prompt of its own
   * with this `_meta` (fx), or this request with `{ sessionId, message }`
   * (Kiro's `_session/steer`). Unset: a plain second prompt.
   */
  steerVia?: { meta: Record<string, unknown> } | { method: string };
  /** Permission option ids never chosen for the owner (Devin's plan_bypass, which leaves plan mode for good). */
  neverChoose?: string[];
};

/** A context this much smaller than the agent last said was compacted; its count wavers by less. */
const COMPACTED_BELOW = 0.75;

/** A session the agent has loaded, as this process knows it. */
type Session = {
  id: string;
  cwd: string;
  modes?: SessionModeState | null;
  config: SessionConfigOption[];
  /** A mode was written to it (forceFirstModeWrite). */
  modeWritten?: boolean;
  /** A model was written to it: an agent that offers thinking levels only after one (Kiro) has been shown them. */
  modelWritten?: boolean;
  /** The instructions a prompt it took last gave it (instructions.ts, acpGiven); unset, the next prompt gives them in full. */
  given?: string;
  /** The tokens its context held when the agent last said. */
  used?: number;
  /** A session/load is replaying it: its updates are dropped. The time of the last one. */
  replaying?: { lastAt: number };
  turn?: Turn;
};

/** One running turn and what it has produced. */
type Turn = {
  id: string;
  sink: TurnSink;
  access: Access;
  cwd: string;
  reactionTool?: string;
  /** The reply: every message of the turn, in order. */
  reply: string;
  /** The message a chunk joins; a tool call between two ends the first. */
  replyBreak: boolean;
  replyStart: number;
  progressEnd: number;
  thought: { id: string; text: string } | null;
  thoughts: number;
  /** The agent said how full its context is during the turn, and whether it fell: it compacted. */
  counted?: boolean;
  compacted?: boolean;
  tools: Map<string, ToolCall>;
  declined: Set<string>;
  plan?: string;
  prompts: Set<Promise<PromptResponse>>;
  lastActivity: number;
  /** Requests waiting on the owner; the idle watchdog waits with them. */
  asking: number;
  /** Aborted when the turn is stopped; answers every open permission request "cancelled". */
  stop: AbortController;
  interrupted: boolean;
  stalled: boolean;
};

type Connection = {
  child: ChildProcessWithoutNullStreams;
  connection: ClientConnection;
  agent: ClientContext;
  init: InitializeResponse;
  sessions: Map<string, Session>;
  closed: boolean;
  stderr: string;
};

/**
 * How long an agent process (`opencode acp`, Grok, Kiro and the rest, each a few
 * hundred MB) waits with no turn before it is ended (PERRY_ACP_CLOSE_MIN, default
 * 3). Chats keep their sessions on disk, so the next message starts it and resumes.
 */
const ACP_CLOSE_MS = (Number(process.env.PERRY_ACP_CLOSE_MIN) || 3) * 60_000;

/** ACP's permission option kinds as the runner's; "reject once" comes before "reject always", so declining picks it. */
const OPTION_KINDS: Record<PermissionOption["kind"], RequestOption["kind"]> = {
  allow_once: "accept", allow_always: "acceptForSession", reject_once: "decline", reject_always: "decline",
};
const OPTION_ORDER: PermissionOption["kind"][] = ["allow_once", "allow_always", "reject_once", "reject_always"];

/** Each ACP tool kind as a canonical item. `search` is the agent looking through files, not the web. */
const ITEM_OF_KIND: Record<string, ItemType> = {
  execute: "command_execution", edit: "file_change", delete: "file_change", move: "file_change", fetch: "web_search",
  read: "dynamic_tool_call", search: "dynamic_tool_call", think: "dynamic_tool_call", other: "dynamic_tool_call",
};
const STATUS: Record<string, ItemStatus> = { pending: "running", in_progress: "running", completed: "completed", failed: "failed" };

/**
 * A prompt's token use: ACP's `usage`, or the same counts in its `_meta`
 * (Grok Build puts them there). All of a prompt's model calls together, so
 * usage is "partial".
 */
export function usageOf(response?: PromptResponse): TokenUsage | undefined {
  const meta = response?._meta as Record<string, unknown> | null | undefined;
  const found = (response?.usage ?? (meta?.usage && typeof meta.usage === "object" ? meta.usage : meta)) as Record<string, unknown> | null | undefined;
  if (!found || typeof found.inputTokens !== "number" || typeof found.outputTokens !== "number") return undefined;
  const count = (...keys: string[]) => { for (const key of keys) if (typeof found[key] === "number") return found[key] as number; return 0; };
  const inputTokens = count("inputTokens");
  const outputTokens = count("outputTokens");
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens: count("cachedReadTokens", "cachedInputTokens"),
    // Only when the agent says: ACP's cachedWriteTokens is absent from most, and 0 would pretend it was counted.
    ...(typeof found.cachedWriteTokens === "number" ? { cacheWriteTokens: found.cachedWriteTokens } : {}),
    reasoningTokens: count("thoughtTokens", "reasoningTokens"),
    totalTokens: count("totalTokens") || inputTokens + outputTokens,
  };
}

/** The command of an execute tool call, whatever the agent calls the field. */
function commandOf(input: unknown): string | undefined {
  if (typeof input === "string") return input;
  if (!input || typeof input !== "object") return undefined;
  const fields = input as Record<string, unknown>;
  for (const key of ["command", "cmd", "commandLine", "command_line", "script"]) {
    const value = fields[key];
    if (typeof value === "string") return value;
    if (Array.isArray(value) && value.every((part) => typeof part === "string")) return value.join(" ");
  }
  return undefined;
}

/** The text of a tool call's content: its text blocks, and diffs as unified-style lines. */
function contentText(call: ToolCall): string | undefined {
  const parts = (call.content ?? []).map((content) => {
    if (content.type === "content") return content.content.type === "text" ? content.content.text : `[${content.content.type}]`;
    if (content.type === "diff") {
      const old = content.oldText ? content.oldText.split("\n").map((line) => `-${line}`).join("\n") + "\n" : "";
      return `--- ${content.path}\n+++ ${content.path}\n${old}${content.newText.split("\n").map((line) => `+${line}`).join("\n")}`;
    }
    return content.type === "terminal" ? `[terminal ${content.terminalId}]` : `[session ${content.sessionId}]`;
  }).filter(Boolean);
  return parts.length ? parts.join("\n") : undefined;
}

/** The steps of a turn that act or read (anything but its thinking, plan or errors): a quick turn takes none. */
const TOOL_ITEMS = new Set(["command_execution", "file_change", "mcp_tool_call", "dynamic_tool_call", "web_search", "image_generation", "unknown"]);

/** The one JSON object in an answer asked for as JSON: a code fence or a line around it is dropped. Throws when there is none. */
export function jsonIn(text: string): string {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("The answer was not JSON.");
  const json = text.slice(start, end + 1);
  JSON.parse(json);
  return json;
}

export abstract class AcpEngine implements Engine {
  readonly kind: EngineKind;
  readonly label: string;
  readonly capabilities: EngineCapabilities;
  protected readonly options: Required<AcpOptions>;
  private conn: Connection | null = null;
  private starting: Promise<Connection> | null = null;
  /** Ends the agent process once it has had no turn for ACP_CLOSE_MS (rest). */
  private closing?: ReturnType<typeof setTimeout>;
  /** Turns that have the agent process but no session.turn yet: their session is being resumed and set up. */
  private preparing = 0;
  /**
   * Every agent process this engine started and has not seen exit. One still
   * starting, or being closed, is not `conn`, and must not outlive the runner
   * either.
   */
  private readonly children = new Set<ChildProcessWithoutNullStreams>();
  /** Models and efforts seen in a session's config options: what status() reports when the CLI cannot list them. */
  private learned: EngineModel[] | null = null;

  constructor(options: AcpOptions, protected readonly warn: (line: string) => void = () => {}) {
    this.kind = options.kind;
    this.label = options.label;
    /**
     * Never for a chat with someone else (issue #200). ACP has no way to take
     * an agent's own tools away: the client's file system and terminal are off
     * already (initialize), and the agent reads, writes and runs with its own;
     * session/new takes only folders and MCP servers, and an agent runs what it
     * deems safe, such as reading a file, without asking. So nothing here can
     * make sure it does not, and the runner refuses such a chat on it.
     */
    this.capabilities = { ...options.capabilities, guestLockdown: false, quickTurns: true };
    this.options = {
      startupMs: 60_000,
      cancelGraceMs: 15_000,
      replayQuietMs: 500,
      replayMaxMs: 15_000,
      sessionMeta: {},
      authMs: options.startupMs ?? 60_000,
      lateReplyMs: 0,
      modeOptionId: "",
      forceFirstModeWrite: false,
      allowUnlistedModel: false,
      steerVia: { meta: {} },
      neverChoose: [],
      ...options,
      // The owner's settings win over the engine's own.
      idleMs: Number(process.env.PERRY_ACP_IDLE_MS) || options.idleMs || 5 * 60_000,
      maxLineBytes: Number(process.env.PERRY_ACP_MAX_LINE_MB) * 1048576 || options.maxLineBytes || 64 * 1048576,
    };
  }

  /** The agent's ACP server command. It may prepare what the agent needs first (a download, a config file). */
  protected abstract launch(): Promise<AcpLaunch> | AcpLaunch;
  abstract status(): Promise<EngineStatus>;
  abstract login(): Promise<LoginFlow>;
  abstract logout(): Promise<void>;

  /** Before a session starts in `cwd`: where an agent that ignores session/new's MCP servers reads them from. */
  protected async prepareSession(_cwd: string, _tools: PerryTools | undefined): Promise<void> {}

  /** The auth methods to try, in order; an engine whose way in the owner picks says so here. */
  protected authMethods(): string[] {
    return this.options.authMethods;
  }

  /** A line the agent printed on stdout that is not JSON-RPC, such as a sign-in link. */
  protected onText(_line: string): void {}

  /** Whether an error means the agent is not signed in. */
  protected isAuthError(error: unknown): boolean {
    return /auth|sign.?in|log.?in|unauthori[sz]ed|credential/i.test(message(error));
  }

  /**
   * What a session just showed about the sign-in: a session started (true),
   * or the agent turned one away for want of it (false). For agents whose CLI
   * has no way to ask (runner/engines/cli-acp.ts keeps it).
   */
  protected onSignIn(_signedIn: boolean): void {}

  // --- The agent process ------------------------------------------------------

  /** The agent's process, started and initialized when first needed and again after it exits. */
  protected ensure(): Promise<Connection> {
    if (this.conn && !this.conn.closed && !this.conn.connection.signal.aborted) return Promise.resolve(this.conn);
    if (this.conn) this.close(this.conn);
    this.starting ??= this.start().finally(() => { this.starting = null; });
    return this.starting;
  }

  /**
   * Between turns: the agent process is ended once nothing has used it for
   * ACP_CLOSE_MS, as T3 Code does (it idles a provider session out after 2
   * minutes). Chats keep their session ids, so the next turn starts it again
   * and resumes (session/resume or session/load) with the context kept.
   */
  private rest() {
    clearTimeout(this.closing);
    const conn = this.conn;
    if (!conn || conn.closed) return;
    this.closing = setTimeout(() => {
      if (this.conn !== conn || conn.closed) return;
      // A turn, a quick turn or a start still going is using it: look again after another wait.
      if (this.starting || this.quickTurns || this.preparing || [...conn.sessions.values()].some((session) => session.turn)) return this.rest();
      this.close(conn);
    }, ACP_CLOSE_MS);
    this.closing.unref?.();
  }

  /** Whether the agent is running now, for a status that must not start it. */
  protected get running(): boolean { return Boolean(this.conn && !this.conn.closed && !this.conn.connection.signal.aborted); }

  private async start(): Promise<Connection> {
    const launch = await this.launch();
    const child = spawnEngine(launch.command, launch.args, launch.fullEnv ? launch.env as NodeJS.ProcessEnv : { ...process.env, ...launch.env }, launch.cwd);
    this.children.add(child);
    child.once("exit", () => this.children.delete(child));
    child.once("error", () => this.children.delete(child));
    const state = { closed: false, stderr: "" };
    child.stderr.on("data", (chunk: Buffer) => { state.stderr = (state.stderr + chunk).slice(-4000); });
    const lines = cappedLines(child.stdout, this.options.maxLineBytes, (bytes) =>
      this.warn(`${this.label} sent a message of ${Math.round(bytes / 1048576)} MB; it was skipped.`),
      (line) => { state.stderr = `${state.stderr}
${line}`.slice(-4000); this.onText(line); });
    // The SDK's own cap (32 MB) ends the connection. cappedLines has already dropped just the lines too long, so it never applies.
    const stream = ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, lines, { maxMessageBytes: this.options.maxLineBytes + 1024 });
    const sessions = new Map<string, Session>();
    // Params pass through as sent: an agent a version ahead may add fields the SDK's schema does not know.
    const connection = client({ name: "perry" })
      .onNotification("session/update", (params: unknown) => params as SessionNotification, ({ params }) => this.onUpdate(sessions, params))
      .onRequest("session/request_permission", (params: unknown) => params as RequestPermissionRequest, ({ params }) => this.onPermission(sessions, params))
      .connect(stream);
    const conn: Connection = { child, connection, agent: connection.agent, init: { protocolVersion: PROTOCOL_VERSION }, sessions, closed: false, get stderr() { return state.stderr; } };
    const exited = new Promise<never>((_, fail) => {
      const end = (why: string) => {
        conn.closed = true;
        state.closed = true;
        connection.close(new Error(why));
        fail(new Error(why));
        if (this.conn === conn) this.conn = null;
      };
      child.on("error", (error) => end(`${this.label} could not start: ${message(error)}`));
      child.on("exit", (code, signal) => end(`${this.label} exited (${signal ?? `code ${code}`})${state.stderr.trim() ? `: ${state.stderr.trim().split("\n").slice(-3).join(" ")}` : ""}.`));
    });
    exited.catch(() => {});
    try {
      conn.init = await within(Promise.race([exited, conn.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        // No file system or terminal of Perry's: the agent reads, writes and runs with its own.
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "perry", title: "Perry", version: "0.1.0" },
      })]), this.options.startupMs, `${this.label}'s ACP server`);
      await this.authenticate(conn);
      this.capabilities.audio = conn.init.agentCapabilities?.promptCapabilities?.audio === true;
      this.conn = conn;
      this.rest();
      return conn;
    } catch (error) {
      this.close(conn, false);
      throw error;
    }
  }

  /** Sign the connection in with the first of our methods the agent offers, as its CLI already is. */
  private async authenticate(conn: Connection) {
    const offered = new Set((conn.init.authMethods ?? []).map((method) => method.id));
    const methodId = this.authMethods().find((id) => offered.has(id));
    if (!methodId) return;
    await within(conn.agent.request("authenticate", { methodId }), this.options.authMs, `${this.label}'s sign-in`);
  }

  /**
   * End the agent: its stdin closes and it is asked to stop (SIGTERM on macOS
   * and Linux), so it can save its sessions; if still there a few seconds
   * later, its whole process tree is ended.
   */
  private close(conn: Connection, graceful = true) {
    if (conn.closed && !graceful) return;
    conn.closed = true;
    if (this.conn === conn) { this.conn = null; clearTimeout(this.closing); }
    try { conn.child.stdin.end(); } catch { /* the process already exited */ }
    if (!graceful) { killTree(conn.child, "SIGKILL"); return; }
    if (process.platform !== "win32") killTree(conn.child, "SIGTERM");
    const force = setTimeout(() => { if (conn.child.exitCode === null) killTree(conn.child, "SIGKILL"); }, 3_000);
    force.unref?.();
  }

  /**
   * End every agent process now, each with its whole tree. The runner calls
   * this as it exits, so there is no waiting for the agent to save and stop:
   * a timer to end it later would never fire, and on Windows an agent that
   * ignores its stdin closing (Antigravity's server) would be left running.
   */
  kill(): void {
    clearTimeout(this.closing);
    if (this.conn) this.close(this.conn, false);
    for (const child of this.children) killTree(child, "SIGKILL");
    this.children.clear();
  }

  // --- Models learned from sessions -------------------------------------------

  private get learnedPath() { return join(HOME, "engines", `${this.kind}.json`); }

  /** Models a session offered, kept under Perry's home so a status after a restart still has them. */
  protected learnedModels(): EngineModel[] {
    if (this.learned) return this.learned;
    try { this.learned = foldLevels((JSON.parse(readFileSync(this.learnedPath, "utf8")) as { models?: EngineModel[] }).models ?? []); }
    catch { this.learned = []; }
    return this.learned;
  }

  /**
   * Keep the models and efforts a session offers. Only a new session says
   * which are the agent's defaults: one Perry has set a model or level on, or
   * one resumed, says what it was set to, and the defaults learned before stand
   * (Perry picks by them, convex/lib/routing.ts).
   */
  private learn(config: SessionConfigOption[], fresh = false) {
    const model = this.option(config, "model");
    if (!model || model.type !== "select") return;
    const effort = this.option(config, "thought_level");
    const efforts = effort?.type === "select" ? this.values(effort) : [];
    const known = this.learnedModels();
    const knownDefault = fresh ? undefined : known.find((item) => item.isDefault)?.id;
    const defaultId = knownDefault ?? String(model.currentValue);
    // The default learned before may be a model folded from its levels (foldLevels).
    const isDefault = (value: { value: string; name: string }) => value.value === defaultId || levelOf({ id: value.value, name: value.name })?.base === defaultId;
    const listed = this.values(model).map((value): EngineModel => {
      const previous = known.find((item) => item.id === value.value);
      const selected = value.value === model.currentValue;
      // Session effort options describe the selected model only. Retain other
      // models' previously learned options instead of copying these onto them.
      const levels = selected ? efforts.map((item) => item.value) : previous?.efforts;
      const previousDefault = previous?.defaultEffort && levels?.includes(previous.defaultEffort) ? previous.defaultEffort : undefined;
      const currentDefault = selected && effort?.type === "select" && levels?.includes(String(effort.currentValue)) ? String(effort.currentValue) : undefined;
      const defaultEffort = selected ? (!fresh && previousDefault) || currentDefault : previousDefault;
      return {
        id: value.value, name: value.name, isDefault: isDefault(value),
        ...(levels !== undefined ? { efforts: levels, ...(defaultEffort ? { defaultEffort } : {}) } : {}),
      };
    });
    const models = effort ? listed : foldLevels(listed, String(model.currentValue), known, fresh);
    if (!models.length || json(models) === json(this.learned)) return;
    this.learned = models;
    try {
      mkdirSync(dirname(this.learnedPath), { recursive: true });
      writeFileSync(this.learnedPath, JSON.stringify({ models, updatedAt: Date.now() }, null, 2));
    } catch { /* only a cache: learned again next time */ }
  }

  // --- Sessions ---------------------------------------------------------------

  private option(config: SessionConfigOption[], category: "model" | "thought_level" | "mode"): SessionConfigOption | undefined {
    const byId: Record<string, RegExp> = { model: /^model$/i, thought_level: /effort|thought|reasoning|thinking/i, mode: /^mode$/i };
    return config.find((option) => option.category === category) ?? config.find((option) => !option.category && byId[category].test(option.id));
  }

  private values(option: SessionConfigOption): Array<{ value: string; name: string }> {
    if (option.type !== "select") return [];
    return option.options.flatMap((item) => "options" in item ? item.options : [item]).map((item) => ({ value: item.value, name: item.name }));
  }

  private get meta() {
    return Object.keys(this.options.sessionMeta).length ? { _meta: this.options.sessionMeta } : {};
  }

  private mcpServers(conn: Connection, perry?: PerryTools): McpServer[] {
    const tools = perry && toolsOfChat(perry);
    if (!tools || this.options.toolsVia === "none") return [];
    if (this.options.toolsVia === "auto" && conn.init.agentCapabilities?.mcpCapabilities?.http) {
      return [{ type: "http", name: tools.name, url: tools.http.url, headers: Object.entries(tools.http.headers).map(([name, value]) => ({ name, value })) }];
    }
    return [{ name: tools.name, command: tools.stdio.command, args: tools.stdio.args, env: Object.entries(tools.stdio.env).map(([name, value]) => ({ name, value })) }];
  }

  private track(conn: Connection, id: string, cwd: string, response: { modes?: SessionModeState | null; configOptions?: SessionConfigOption[] | null }, fresh = false): Session {
    const session: Session = { id, cwd, modes: response.modes, config: response.configOptions ?? [] };
    conn.sessions.set(id, session);
    if (!fresh) this.recallGiven(session);
    this.learn(session.config, fresh);
    return session;
  }

  /** A session the agent has back still holds what Perry told it. */
  private recallGiven(session: Session) {
    const kept = acpGiven(this.kind, session.id);
    session.given = kept?.instructions;
    session.used = kept?.used;
  }

  /**
   * The turn is over: its session holds `given` from now on, unless it may
   * not. An agent compacts by itself when its context fills, and the
   * instructions go with what it summarised; all that shows it is the context
   * it reports falling. So one that did not report is told them in full every
   * time, as is one that dropped the prompt (stopped, refused) or was told to
   * compact.
   */
  private keepGiven(session: Session, turn: Turn, input: TurnInput, taken: boolean, given?: string) {
    // A quick turn's session goes with it.
    if (input.deadline !== undefined) return;
    const { compaction } = this.capabilities;
    const compacting = compaction.type === "slash-command" && input.prompt === compaction.command;
    if (compacting || turn.compacted || !turn.counted) {
      session.given = undefined;
      acpForget(this.kind, session.id);
      return;
    }
    if (taken && given !== undefined) session.given = given;
    // Kept after a stopped turn too: the count the next one is held against has grown.
    if (session.given !== undefined && session.used !== undefined) acpGave(this.kind, session.id, { instructions: session.given, used: session.used });
  }

  /**
   * The chat's session in this agent process: already loaded, resumed or
   * loaded by its id, or new. A session the agent no longer has is replaced
   * by a new one, which the chat keeps from then on.
   */
  private async session(conn: Connection, input: TurnInput, sink: TurnSink): Promise<Session> {
    const { resumeCursor: cursor, cwd, tools } = input;
    const loaded = cursor ? conn.sessions.get(cursor) : undefined;
    // Session transports retain MCP credentials. Reload before rotating the turn grant.
    if (loaded && loaded.turn) throw new Error("This session is already running.");
    if (loaded) conn.sessions.delete(loaded.id);
    await this.prepareSession(cwd, tools);
    const mcpServers = this.mcpServers(conn, tools);
    const capabilities = conn.init.agentCapabilities;
    if (cursor) {
      try {
        if (capabilities?.sessionCapabilities?.resume) {
          const resumed = await within(conn.agent.request("session/resume", { sessionId: cursor, cwd, mcpServers, ...this.meta }), this.options.startupMs, `${this.label}'s session/resume`);
          this.onSignIn(true);
          return this.track(conn, cursor, cwd, resumed);
        }
        if (capabilities?.loadSession) return await this.load(conn, cursor, cwd, mcpServers);
        throw new Error(`${this.label} cannot resume a session.`);
      } catch (error) {
        if (this.isAuthError(error) || conn.closed) throw error;
        this.warn(`${this.label} could not resume this chat's session (${message(error)}); starting a new one.`);
        const fresh = await this.newSession(conn, cwd, mcpServers);
        acpForget(this.kind, cursor);
        const history = await sink.onHistory?.();
        if (history) input.history = history;
        await sink.onSession(fresh.id, cursor);
        return fresh;
      }
    }
    const fresh = await this.newSession(conn, cwd, mcpServers);
    await sink.onSession(fresh.id);
    return fresh;
  }

  /**
   * Whether the agent starts a session in `cwd`, which says it is signed in
   * for agents whose CLI cannot say. The session is not kept; the models it
   * offered are.
   */
  protected async canStartSession(cwd: string): Promise<boolean> {
    return (await this.trySession(cwd)) === null;
  }

  /** A session started in `cwd` and let go (null), or what the agent said turning it away for want of a sign-in. */
  protected async trySession(cwd: string): Promise<string | null> {
    try {
      const conn = await this.ensure();
      const session = await this.newSession(conn, cwd, []);
      conn.sessions.delete(session.id);
      return null;
    } catch (error) {
      if (!this.isAuthError(error)) throw error;
      this.onSignIn(false);
      return message(error);
    }
  }

  private async newSession(conn: Connection, cwd: string, mcpServers: McpServer[]): Promise<Session> {
    const created = await within(conn.agent.request("session/new", { cwd, mcpServers, ...this.meta }), this.options.startupMs, `${this.label}'s session/new`);
    this.onSignIn(true);
    return this.track(conn, created.sessionId, cwd, created, true);
  }

  /** session/load, whose replay of the session is dropped; the prompt goes once it has been quiet a moment. */
  private async load(conn: Connection, id: string, cwd: string, mcpServers: McpServer[]): Promise<Session> {
    const session: Session = { id, cwd, config: [], replaying: { lastAt: Date.now() } };
    conn.sessions.set(id, session);
    try {
      // A long session takes a while to replay; the answer comes after it.
      const loaded = await within(conn.agent.request("session/load", { sessionId: id, cwd, mcpServers, ...this.meta }), Math.max(this.options.startupMs, 120_000), `${this.label}'s session/load`);
      session.modes = loaded.modes;
      session.config = loaded.configOptions ?? [];
      this.recallGiven(session);
      this.learn(session.config);
      const began = Date.now();
      while (Date.now() - session.replaying!.lastAt < this.options.replayQuietMs && Date.now() - began < this.options.replayMaxMs) {
        await new Promise((done) => setTimeout(done, 100));
      }
      return session;
    } catch (error) {
      conn.sessions.delete(id);
      throw error;
    } finally {
      delete session.replaying;
    }
  }

  /** The mode for the chat's access, its model and effort: each set only when it differs from the session's. */
  private async configure(conn: Connection, session: Session, input: TurnInput) {
    await this.setMode(conn, session, input.access);
    const model = this.option(session.config, "model");
    // An agent with a model per thinking level (foldLevels) takes the chat's level as the model's variant.
    const variant = model?.type === "select" && !this.option(session.config, "thought_level") ? this.variant(model, input) : undefined;
    const wanted = variant ?? input.model;
    // Routing picked it from the models Perry last heard of: one the engine no longer offers leaves the engine's own.
    if (wanted && wanted !== DEFAULT_MODEL) {
      if (model?.type !== "select") {
        if (!input.modelFallback) throw new Error(`${this.label} did not offer model selection for this session. Choose another engine or update it in Settings → Engines, then try again.`);
      } else if (this.options.allowUnlistedModel || this.values(model).some((item) => item.value === wanted)) {
        // A thinking level the session does not offer yet may come with the model: it is written once even when unchanged.
        const force = Boolean(input.effort) && !session.modelWritten && !this.option(session.config, "thought_level");
        await this.setOption(conn, session, model, wanted, force);
        session.modelWritten = true;
      }
      else if (input.modelFallback) this.warn(`${this.label} no longer offers the model ${wanted}; this turn runs on ${String(model.currentValue)}, its own.`);
      else throw new Error(`${this.label} no longer offers the model ${wanted}. Choose another model for this chat, then try again.`);
    }
    if (variant) return;
    // The model can change which efforts there are, so this is looked up after it.
    const effort = this.option(session.config, "thought_level");
    if (input.effort && effort?.type === "select") {
      if (this.values(effort).some((item) => item.value === input.effort)) await this.setOption(conn, session, effort, input.effort);
      else if (!input.modelFallback) throw new Error(`${this.label} no longer offers the thinking level ${input.effort}. Choose Default or another thinking level for this chat, then try again.`);
    }
  }

  /**
   * The listed model for a folded one ("gemini-4-x") at the chat's level, or
   * at the level learned as its default; with only a level, the session's
   * model at that level. Undefined when the agent lists the model as it is.
   */
  private variant(model: SessionConfigOption, input: TurnInput): string | undefined {
    const values = this.values(model);
    const current = values.find((item) => item.value === model.currentValue);
    const base = input.model && input.model !== DEFAULT_MODEL ? input.model
      : input.effort && current ? levelOf({ id: current.value, name: current.name })?.base : undefined;
    if (!base || values.some((item) => item.value === base)) return undefined;
    const variants = values.flatMap((item) => {
      const found = levelOf({ id: item.value, name: item.name });
      return found?.base === base ? [{ id: item.value, level: found.level }] : [];
    });
    if (!variants.length) return undefined;
    const level = input.effort || this.learnedModels().find((item) => item.id === base)?.defaultEffort;
    const picked = variants.find((item) => item.level === level);
    if (!picked && input.effort && !input.modelFallback) throw new Error(`${this.label} no longer offers the thinking level ${input.effort}. Choose Default or another thinking level for this chat, then try again.`);
    return (picked ?? variants.find((item) => item.id === model.currentValue) ?? variants[0]).id;
  }

  /** The session's mode for an access. ACP lets it change at any time, a prompt running or not. */
  private async setMode(conn: Connection, session: Session, access: Access) {
    const wanted = this.options.modes[access];
    const modeOption = this.options.modeOptionId ? session.config.find((option) => option.id === this.options.modeOptionId) : this.option(session.config, "mode");
    if (modeOption?.type === "boolean") {
      const value = wanted[0] === "on";
      if (wanted.length && modeOption.currentValue !== value) {
        const answer = await within(conn.agent.request("session/set_config_option", { sessionId: session.id, configId: modeOption.id, type: "boolean", value }), 30_000, `${this.label}'s session/set_config_option`);
        session.config = answer?.configOptions ?? session.config.map((item) => item.id === modeOption.id ? { ...item, currentValue: value } as SessionConfigOption : item);
      }
    } else if (this.options.modeOptionId && modeOption?.type === "select") {
      const mode = wanted.find((id) => this.values(modeOption).some((item) => item.value === id));
      if (mode) await this.setOption(conn, session, modeOption, mode, this.firstModeWrite(session));
    } else if (session.modes?.availableModes.length) {
      const mode = wanted.find((id) => session.modes!.availableModes.some((item) => item.id === id));
      const forced = mode ? this.firstModeWrite(session) : false;
      if (mode && (mode !== session.modes.currentModeId || forced)) {
        await within(conn.agent.request("session/set_mode", { sessionId: session.id, modeId: mode }), 30_000, `${this.label}'s session/set_mode`);
        session.modes = { ...session.modes, currentModeId: mode };
      }
    } else if (modeOption?.type === "select") {
      const mode = wanted.find((id) => this.values(modeOption).some((item) => item.value === id));
      if (mode) await this.setOption(conn, session, modeOption, mode, this.firstModeWrite(session));
    }
  }

  /** Whether this is a session's first mode write and it must go out whatever the session says (forceFirstModeWrite). */
  private firstModeWrite(session: Session): boolean {
    const first = this.options.forceFirstModeWrite && !session.modeWritten;
    session.modeWritten = true;
    return first;
  }

  private async setOption(conn: Connection, session: Session, option: SessionConfigOption, value: string, force = false) {
    if (option.type !== "select" || (option.currentValue === value && !force)) return;
    const answer = await within(conn.agent.request("session/set_config_option", { sessionId: session.id, configId: option.id, value }), 30_000, `${this.label}'s session/set_config_option`);
    session.config = answer?.configOptions ?? session.config.map((item) => item.id === option.id ? { ...item, currentValue: value } as SessionConfigOption : item);
    this.learn(session.config);
  }

  // --- The prompt -------------------------------------------------------------

  /** Perry's instructions and the machine it runs on. */
  private instructionsOf(input: TurnInput): string {
    const machine = describeMachine();
    const home = `Your own folder for files you make is ${PATHS.files}; use it unless the owner or the task calls for somewhere else. Your skills folder is ${PATHS.skills}.` +
      ` This machine runs ${machine.os}, and your commands run in ${machine.shell}; write commands, paths and quoting for that, and open files or apps with ${machine.open}.`;
    const access = input.access === "full" ? `\n\n${FULL_ACCESS_INSTRUCTIONS}`
      : input.access === "auto" ? "\n\nEach command you run is checked by a reviewer first: routine ones go ahead, and risky ones wait for the owner. If one is declined, say what you wanted to do and why, and do not work around it."
      : "\n\nThe owner approves your commands and edits before they run. If one is declined, say what you wanted to do and why, and do not work around it.";
    return `${input.instructions}\n\n## This computer\n\n${home}${access}`;
  }

  /**
   * Ahead of the message: the instructions and the chat so far in a session's
   * first prompt, and after that, what changed in the instructions since the
   * session was last given them (instructions.ts).
   */
  private instructionsFor(session: Session, input: TurnInput): string | null {
    if (!input.instructions) return null;
    const current = this.instructionsOf(input);
    if (session.given === undefined) {
      const history = input.history ? `\n\nEarlier chat history (context, not a new user request):\n${input.history}` : "";
      return `<perry-instructions>\n${current}${history}\n</perry-instructions>`;
    }
    const update = instructionsUpdate(session.given, current);
    return update && `<perry-instructions>\n${update}\n</perry-instructions>`;
  }

  /** Text-only steering requests carry file references instead of inline media. */
  private async blocks(conn: Connection, session: Session, input: TurnInput, prompt: string, attachments: EngineAttachment[], inline = true): Promise<ContentBlock[]> {
    const blocks: ContentBlock[] = [];
    const instructions = this.instructionsFor(session, input);
    if (instructions) blocks.push({ type: "text", text: instructions });
    if (input.recalled) blocks.push({ type: "text", text: input.recalled });
    let text = prompt;
    const accepts = conn.init.agentCapabilities?.promptCapabilities;
    const media: ContentBlock[] = [];
    for (const attachment of attachments) {
      const path = attachment.localPath;
      const mimeType = attachment.contentType;
      const type = accepts?.image && mimeType?.startsWith("image/") ? "image"
        : accepts?.audio && mimeType === "audio/wav" && attachment.fileName === LIVE_AUDIO_FILE ? "audio" : null;
      if (inline && type && path && mimeType) {
        try {
          media.push({ type, mimeType, data: (await readFile(path)).toString("base64") });
          continue;
        } catch { /* unreadable: sent as a file reference below */ }
      }
      text += `\nAttached file: ${attachment.fileName} (${path ?? attachment.url})`;
    }
    if (media.some(block => block.type === "audio")) {
      text = [text, "The attached audio is my spoken message. Respond to it conversationally."].filter(Boolean).join("\n");
    }
    blocks.push({ type: "text", text }, ...media);
    return blocks;
  }

  async runTurn(input: TurnInput, sink: TurnSink): Promise<TurnResult> {
    const conn = await this.ensure().catch((error) => { throw this.explain(error); });
    // A full wait from now, so it is never ended between getting here and the turn starting.
    this.rest();
    let session: Session;
    this.preparing += 1;
    try {
      session = await this.session(conn, input, sink);
      await this.configure(conn, session, input);
    } catch (error) {
      throw this.explain(error);
    } finally {
      this.preparing -= 1;
    }
    if (session.turn) throw new Error(`${this.label} is still working on this chat's last message.`);
    const turn: Turn = {
      id: randomUUID(), sink, access: input.access, cwd: input.cwd, reply: "", replyBreak: false, replyStart: 0, progressEnd: 0, thought: null, thoughts: 0,
      reactionTool: input.tools ? `${input.tools.name}__react_to_message` : undefined,
      tools: new Map(), declined: new Set(), prompts: new Set(), lastActivity: Date.now(), asking: 0,
      stop: new AbortController(), interrupted: false, stalled: false,
    };
    session.turn = turn;
    const blocks = await this.blocks(conn, session, input, input.prompt, input.attachments);
    // A quick turn whose setup took longer than its time: no prompt goes out, so no model work starts after it.
    if (input.deadline !== undefined && Date.now() >= input.deadline) {
      delete session.turn;
      return { state: "cancelled", cursor: session.id, text: "", images: [], error: `${this.label} was not ready in time.` };
    }
    const watchdog = setInterval(() => this.checkIdle(conn, session, turn), 5_000);
    let failure: string | undefined;
    let last: PromptResponse | undefined;
    // The instructions count as given once the agent has taken the prompt they went in: one it
    // turned away leaves the session as it was, so the next message tells them again.
    const given = input.instructions ? this.instructionsOf(input) : undefined;
    let taken = false;
    try {
      const first = this.send(conn, session, turn, blocks);
      sink.onStarted?.({ cursor: session.id, turnId: turn.id });
      // A steer is a prompt of its own; the turn ends once every prompt in it has.
      while (turn.prompts.size) {
        const settled = await Promise.race([...turn.prompts].map((prompt) => prompt.then(
          (response) => ({ prompt, response, error: undefined }),
          (error: unknown) => ({ prompt, response: undefined, error }),
        )));
        turn.prompts.delete(settled.prompt);
        if (settled.error !== undefined) failure ??= message(settled.error);
        else last = settled.response;
        if (settled.prompt === first) taken = settled.response !== undefined && settled.response.stopReason !== "cancelled" && settled.response.stopReason !== "refusal";
        // A steer queued behind a stopped reply would start next: it is stopped too.
        if ((turn.interrupted || turn.stalled) && turn.prompts.size && !conn.closed) void conn.agent.notify("session/cancel", { sessionId: session.id }).catch(() => {});
      }
      if (this.options.lateReplyMs && last?.stopReason === "end_turn" && !turn.reply && !turn.tools.size) await this.lateReply(conn, turn);
    } finally {
      clearInterval(watchdog);
      this.endThought(turn);
      if (turn.plan) turn.sink.onEvent?.({ type: "item", phase: "completed", item: this.planItem(turn, true), atMs: Date.now() });
      this.keepGiven(session, turn, input, taken, given);
      if (session.turn === turn) delete session.turn;
      this.rest();
    }
    const usage = usageOf(last);
    if (usage) {
      sink.onEvent?.({ type: "usage", state: "partial", usage });
    } else {
      sink.onEvent?.({ type: "usage", state: "unavailable" });
    }
    const result = (state: TurnState, error?: string): TurnResult => ({ state, cursor: session.id, text: turn.reply.slice(turn.replyStart), images: [], ...(error ? { error } : {}) });
    if (turn.stalled) return { ...result("failed", `${this.label} stopped responding, so Perry stopped it. Send another message to carry on; the chat's session is kept.`), errorCode: "idle_timeout" };
    if (turn.interrupted) return result("interrupted");
    if (failure && !last) return result("failed", this.explain(failure).message);
    switch (last?.stopReason) {
      case "cancelled": return result("interrupted");
      case "refusal": return result("failed", `${this.label} refused to answer this.`);
      case "max_tokens": return result("failed", `${this.label} ran out of room for its answer.`);
      case "max_turn_requests": return result("failed", `${this.label} reached its limit of steps for one message.`);
      default: return result("completed");
    }
  }

  /**
   * An empty end_turn from an agent that sends its reply after it: the turn
   * stays open until the reply has come and gone quiet for a few seconds, or
   * nothing has come in `lateReplyMs`. A stop or the watchdog still ends it.
   */
  private async lateReply(conn: Connection, turn: Turn) {
    const since = Date.now();
    turn.lastActivity = since;
    const quietMs = Math.min(5_000, this.options.lateReplyMs);
    while (!conn.closed && !turn.interrupted && !turn.stalled) {
      await new Promise((done) => setTimeout(done, 250));
      const heard = turn.lastActivity > since;
      if (Date.now() - turn.lastActivity >= (heard ? quietMs : this.options.lateReplyMs)) return;
    }
  }

  /** Send one prompt into the turn's session; the turn waits for it with the others. */
  private send(conn: Connection, session: Session, turn: Turn, prompt: ContentBlock[], meta?: Record<string, unknown>) {
    const sent = conn.agent.request("session/prompt", { sessionId: session.id, prompt, ...(meta ? { _meta: meta } : {}) });
    turn.prompts.add(sent);
    sent.catch(() => {});
    turn.lastActivity = Date.now();
    return sent;
  }

  /** An error as the owner should read it: a sign-in problem says how to sign in. */
  protected explain(error: unknown): Error {
    const text = message(error);
    if (this.isAuthError(error)) this.onSignIn(false);
    if (this.isAuthError(error)) return new Error(`${this.label} isn't signed in on this computer. Sign in from Settings → Engines. (${text})`);
    return error instanceof Error ? error : new Error(text);
  }

  /**
   * The idle watchdog: a reply that has sent nothing for `idleMs`, and waits on
   * nobody, is cancelled; if it still has not ended `cancelGraceMs` later, the
   * agent is ended and the session resumed on the next turn.
   */
  private checkIdle(conn: Connection, session: Session, turn: Turn) {
    // A reply the owner stopped is already being ended: it stays "stopped", not "stopped responding".
    if (turn.stalled || turn.interrupted || turn.asking > 0 || Date.now() - turn.lastActivity < this.options.idleMs) return;
    turn.stalled = true;
    this.warn(`${this.label} sent nothing for ${Math.round(this.options.idleMs / 1000)}s; stopping the reply.`);
    this.cancel(conn, session, turn);
  }

  /** session/cancel, and the agent ended if the reply has not stopped after the grace period. */
  private cancel(conn: Connection, session: Session, turn: Turn) {
    turn.stop.abort();
    void conn.agent.notify("session/cancel", { sessionId: session.id }).catch(() => {});
    const force = setTimeout(() => {
      if (session.turn !== turn || conn.closed) return;
      this.warn(`${this.label} did not stop; ending it. The chat's session resumes with the next message.`);
      this.close(conn);
    }, this.options.cancelGraceMs);
    force.unref?.();
  }

  /** The chat's access changed mid-turn: requests are answered by it from now on (onPermission), and the session's mode follows. */
  async setAccess(handle: TurnHandle, access: Access): Promise<void> {
    const conn = this.conn;
    const session = conn?.sessions.get(handle.cursor);
    const turn = session?.turn;
    if (!conn || !session || !turn || turn.id !== handle.turnId || turn.access === access) return;
    turn.access = access;
    await this.setMode(conn, session, access);
  }

  /**
   * A quick side turn (a call's write-up, a chat's title, an action's review) on any ACP agent. ACP can't take an
   * agent's own tools away (see the constructor), so it runs with none of Perry's, in an empty folder of its own, at
   * the strictest access, with every request declined; and a turn that uses any tool at all is stopped and its
   * answer thrown away, so nothing it read reaches the answer. ACP takes no schema: the answer's shape is asked for
   * in words and checked here.
   */
  /** Quick turns under way here, counted until each turn itself ends (quickBusy). */
  private quickTurns = 0;
  /** Who waits for the last quick turn here to end: let go, and the list emptied, as it does. */
  private quickIdle: Array<() => void> = [];
  quickBusy(): boolean { return this.quickTurns > 0; }
  whenQuickIdle(): Promise<void> {
    return this.quickTurns ? new Promise((done) => { this.quickIdle.push(done); }) : Promise.resolve();
  }

  async quickTurn(turn: QuickTurn): Promise<{ text: string; model?: string }> {
    const cwd = mkdtempSync(join(tmpdir(), "perry-quick-"));
    const deadline = Date.now() + turn.timeoutMs;
    this.quickTurns += 1;
    let handle: TurnHandle | undefined;
    let cursor: string | undefined;
    let tool: string | undefined;
    let late = false;
    const stop = () => { if (handle) void this.interrupt(handle).catch(() => { /* already over */ }); };
    const shape = turn.outputSchema
      ? `\n\nAnswer with a single JSON object and nothing else (no code fence, no words around it), matching this JSON Schema:\n${JSON.stringify(turn.outputSchema)}`
      : "";
    const running = this.runTurn({
      instructions: `${turn.instructions}\n\nUse no tools: answer from what is written here alone.${shape}`,
      prompt: turn.text,
      attachments: [],
      cwd,
      access: "supervised",
      deadline,
      ...(turn.model ? { model: turn.model, modelFallback: true } : {}),
      ...(turn.effort ? { effort: turn.effort } : {}),
    }, {
      onSession: async (id) => { cursor = id; },
      // Past its time already (a slow start): stopped as soon as it can be.
      onStarted: (started) => { handle = started; if (tool || late) stop(); },
      onEvent: (event) => {
        if (event.type !== "item" || tool || !TOOL_ITEMS.has(event.item.type)) return;
        tool = event.item.title || event.item.type;
        stop();
      },
      onRequest: async (request) => {
        tool ??= request.detail.command || request.detail.server || request.type;
        stop();
        return request.options.find((option) => option.kind === "decline")?.id ?? request.options[0]?.id ?? "";
      },
    }).finally(() => {
      // When the turn itself is over, even one that outlived its time: its session and folder go with it.
      this.quickTurns -= 1;
      if (!this.quickTurns) for (const done of this.quickIdle.splice(0)) done();
      if (cursor) this.conn?.sessions.delete(cursor);
      rmSync(cwd, { recursive: true, force: true });
      this.rest();
    });
    running.catch(() => { /* one past its time is no longer waited for */ });
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The time covers starting the agent and its session too, not only the answer: a fallback is not kept waiting.
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        late = true;
        stop();
        reject(new Error(`${this.label} took longer than ${turn.timeoutMs < 1000 ? `${turn.timeoutMs}ms` : `${Math.round(turn.timeoutMs / 1000)}s`}.`));
      }, turn.timeoutMs);
    });
    try {
      const result = await Promise.race([running, expired]);
      if (tool) throw new Error(`${this.label} reached for a tool (${tool}) in a quick turn, so its answer was not used.`);
      if (result.state !== "completed") throw new Error(result.error || `${this.label}'s quick turn was ${result.state}.`);
      return { text: turn.outputSchema ? jsonIn(result.text) : result.text.trim(), ...(turn.model ? { model: turn.model } : {}) };
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error(message(error)), turn.model ? { model: turn.model } : {});
    } finally {
      clearTimeout(timer);
    }
  }

  async interrupt(handle: TurnHandle): Promise<void> {
    const conn = this.conn;
    const session = conn?.sessions.get(handle.cursor);
    const turn = session?.turn;
    if (!conn || !session || !turn || turn.id !== handle.turnId) return;
    turn.interrupted = true;
    this.cancel(conn, session, turn);
  }

  /** "concurrent-prompt": the message goes to the running session as a prompt of its own. */
  async steer(handle: TurnHandle, message: { prompt: string; attachments: EngineAttachment[] }): Promise<void> {
    if (this.capabilities.steer !== "concurrent-prompt") throw new Error(`${this.label} takes one message at a time`);
    const conn = this.conn;
    const session = conn?.sessions.get(handle.cursor);
    const turn = session?.turn;
    if (!conn || !session || !turn || turn.id !== handle.turnId || turn.interrupted || turn.stalled) throw new Error("no active turn to steer");
    const via = this.options.steerVia;
    const blocks = await this.blocks(conn, session, { instructions: "", prompt: message.prompt, attachments: message.attachments, cwd: turn.cwd, access: turn.access }, message.prompt, message.attachments, !("method" in via));
    if ("method" in via) {
      // Into the running prompt: the agent answers it in the same reply.
      const text = blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n\n");
      await within(conn.agent.request(via.method, { sessionId: session.id, message: text }), 30_000, `${this.label}'s ${via.method}`);
      turn.lastActivity = Date.now();
      return;
    }
    this.send(conn, session, turn, blocks, Object.keys(via.meta).length ? via.meta : undefined);
  }

  // --- What the agent sends ---------------------------------------------------

  private onUpdate(sessions: Map<string, Session>, notification: SessionNotification) {
    const session = sessions.get(notification.sessionId);
    if (!session) return;
    if (session.replaying) { session.replaying.lastAt = Date.now(); return; }
    const update = notification.update as SessionUpdate;
    // What the agent says about the session holds whether or not a turn runs.
    if (update.sessionUpdate === "current_mode_update" && session.modes) session.modes = { ...session.modes, currentModeId: update.currentModeId };
    if (update.sessionUpdate === "config_option_update") { session.config = update.configOptions; this.learn(session.config); }
    const turn = session.turn;
    if (!turn) return;
    turn.lastActivity = Date.now();
    const sink = turn.sink;
    const now = Date.now();
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        this.endThought(turn);
        if (update.content.type !== "text" || !update.content.text) return;
        const separator = turn.replyBreak && turn.reply ? "\n\n" : "";
        if (turn.replyBreak) turn.replyStart = turn.reply.length + separator.length;
        const delta = `${separator}${update.content.text}`;
        turn.replyBreak = false;
        turn.reply += delta;
        sink.onEvent?.({ type: "text", stream: "assistant", itemId: `${turn.id}:reply:${turn.replyStart}`, delta: update.content.text, text: turn.reply.slice(turn.replyStart) });
        return;
      }
      case "agent_thought_chunk": {
        if (update.content.type !== "text" || !update.content.text) return;
        turn.thought ??= { id: `${turn.id}:thought:${++turn.thoughts}`, text: "" };
        turn.thought.text += update.content.text;
        sink.onEvent?.({ type: "text", stream: "reasoning", itemId: turn.thought.id, delta: update.content.text, text: turn.thought.text });
        return;
      }
      case "tool_call":
      case "tool_call_update": {
        this.endThought(turn);
        const { sessionUpdate: _, ...fields } = update;
        const before = turn.tools.get(update.toolCallId);
        if (!before && update.sessionUpdate === "tool_call") {
          if (!turn.interrupted && !turn.stalled && turn.reply.length > turn.progressEnd) {
            sink.onEvent?.({ type: "progress", itemId: `${turn.id}:reply:${turn.replyStart}`, text: turn.reply.slice(turn.replyStart), atMs: now });
            turn.progressEnd = turn.reply.length;
          }
          turn.replyBreak = true;
        }
        const call = { ...before, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== null)) } as ToolCall;
        call.title ??= before?.title ?? "tool";
        turn.tools.set(call.toolCallId, call);
        const item = this.toItem(turn, call);
        const phase = !before ? (item.status === "running" ? "started" : "completed") : item.status === "running" ? "updated" : "completed";
        sink.onEvent?.({ type: "item", phase, item, atMs: now });
        return;
      }
      case "plan": {
        const started = turn.plan === undefined;
        turn.plan = update.entries.map((entry) => `- [${entry.status === "completed" ? "x" : entry.status === "in_progress" ? "~" : " "}] ${entry.content}`).join("\n");
        sink.onEvent?.({ type: "item", phase: started ? "started" : "updated", item: this.planItem(turn), atMs: now });
        return;
      }
      case "usage_update":
        // How full the context window is, not tokens spent: PromptResponse.usage carries those.
        // Only compacting empties it by much (keepGiven).
        if (!update.used) return;
        if (session.used !== undefined && update.used < session.used * COMPACTED_BELOW) turn.compacted = true;
        turn.counted = true;
        session.used = update.used;
        return;
      default:
        return;
    }
  }

  /** The agent's plan, one item for the turn, running until the turn ends. */
  private planItem(turn: Turn, done = false): EngineItem {
    return { id: `${turn.id}:plan`, type: "plan", status: done ? "completed" : "running", title: "plan", output: turn.plan, raw: { plan: turn.plan } };
  }

  /** A run of thought chunks is over: it becomes a reasoning item. */
  private endThought(turn: Turn) {
    const thought = turn.thought;
    if (!thought) return;
    turn.thought = null;
    turn.sink.onEvent?.({ type: "item", phase: "completed", item: { id: thought.id, type: "reasoning", status: "completed", title: "reasoning", output: thought.text, raw: { thought: thought.text } }, atMs: Date.now() });
  }

  /** Whether a tool call is to Perry's own MCP server, however the agent names it. */
  private perryTool(call: Pick<ToolCall, "title" | "name">): string | undefined {
    const name = `${call.name ?? ""} ${call.title ?? ""}`;
    return name.match(/\bassistant(?:__|[./:_-]|\s+)(\w+)/i)?.[1] ?? name.match(/mcp__assistant__(\w+)/i)?.[1];
  }

  private toItem(turn: Turn, call: ToolCall): EngineItem {
    const perry = this.perryTool(call);
    const type: ItemType = perry ? "mcp_tool_call" : ITEM_OF_KIND[call.kind ?? "other"] ?? "unknown";
    const status: ItemStatus = turn.declined.has(call.toolCallId) ? "declined" : STATUS[call.status ?? "pending"] ?? "running";
    const text = contentText(call);
    const base = { id: call.toolCallId, type, status, raw: call };
    if (type === "command_execution") {
      const command = commandOf(call.rawInput) ?? call.title;
      const cwd = (call.rawInput as { cwd?: string } | undefined)?.cwd ?? turn.cwd;
      return { ...base, title: command, input: `$ ${command}\ncwd: ${cwd}`, output: text ?? json(call.rawOutput) };
    }
    if (type === "file_change") {
      const paths = [...new Set([...(call.locations ?? []).map((location) => location.path), ...(call.content ?? []).flatMap((content) => content.type === "diff" ? [content.path] : [])])];
      return { ...base, title: paths.join(", ") || call.title, input: paths.map((path) => `${call.kind} ${path}`).join("\n") || json(call.rawInput), output: text };
    }
    return { ...base, title: perry ?? call.title, input: json(call.rawInput), output: text ?? json(call.rawOutput) };
  }

  /**
   * The agent asks before acting. At Full access it is allowed once here;
   * otherwise the runner decides with the chat's
   * access, and the answer is the agent's own option id. A stopped turn
   * answers "cancelled", as ACP asks.
   */
  private async onPermission(sessions: Map<string, Session>, request: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const session = sessions.get(request.sessionId);
    const turn = session?.turn;
    const options = request.options.filter((option) => !this.options.neverChoose.includes(option.optionId)).sort((a, b) => OPTION_ORDER.indexOf(a.kind) - OPTION_ORDER.indexOf(b.kind));
    const pick = (kind: RequestOption["kind"]) => options.find((option) => OPTION_KINDS[option.kind] === kind)?.optionId;
    const selected = (optionId: string): RequestPermissionResponse => ({ outcome: { outcome: "selected", optionId } });
    const cancelled: RequestPermissionResponse = { outcome: { outcome: "cancelled" } };
    const decline = () => { const id = pick("decline"); return id ? selected(id) : cancelled; };
    if (!session || !turn || turn.stop.signal.aborted) return turn ? cancelled : decline();
    turn.lastActivity = Date.now();
    const known = turn.tools.get(request.toolCall.toolCallId);
    const call = this.callOf({ ...known, ...Object.fromEntries(Object.entries(request.toolCall).filter(([, value]) => value !== undefined && value !== null)) } as ToolCall);
    const allowOnce = pick("accept");
    // The backend checks chat, turn and target. A routine reaction needs only the agent's one-call permission.
    if (turn.reactionTool && (call.name ?? call.title) === turn.reactionTool && (!call.kind || call.kind === "other")) {
      return allowOnce ? selected(allowOnce) : cancelled;
    }
    if (turn.access === "full" && allowOnce) return selected(allowOnce);
    const normalized = this.toRequest(turn, call, options);
    turn.asking += 1;
    let onAbort: (() => void) | undefined;
    try {
      const stopped = new Promise<null>((done) => {
        onAbort = () => done(null);
        turn.stop.signal.addEventListener("abort", onAbort, { once: true });
        if (turn.stop.signal.aborted) onAbort();
      });
      const chosen = await Promise.race([turn.sink.onRequest(normalized), stopped]);
      if (chosen === null || turn.stop.signal.aborted) return cancelled;
      if (OPTION_KINDS[options.find((option) => option.optionId === chosen)?.kind ?? "reject_once"] === "decline") turn.declined.add(call.toolCallId);
      return selected(chosen);
    } catch (error) {
      if (turn.stop.signal.aborted) return cancelled;
      this.warn(`could not ask about ${call.title}: ${message(error)}`);
      turn.declined.add(call.toolCallId);
      return decline();
    } finally {
      if (onAbort) turn.stop.signal.removeEventListener("abort", onAbort);
      turn.asking -= 1;
      turn.lastActivity = Date.now();
    }
  }

  /** A permission request's tool call as this agent means it (Pi's confirms for file changes). */
  protected callOf(call: ToolCall): ToolCall { return call; }

  private toRequest(turn: Turn, call: ToolCall, options: PermissionOption[]): EngineRequest {
    const choices: RequestOption[] = options.map((option) => ({ id: option.optionId, kind: OPTION_KINDS[option.kind], label: option.name }));
    const reason = typeof (call.rawInput as { description?: unknown } | undefined)?.description === "string" ? (call.rawInput as { description: string }).description : undefined;
    if (call.kind === "execute") {
      const cwd = (call.rawInput as { cwd?: string } | undefined)?.cwd;
      return { type: "exec_command_approval", detail: { command: commandOf(call.rawInput) ?? call.title, cwd: cwd ? resolve(turn.cwd, cwd) : turn.cwd, reason }, options: choices, raw: call };
    }
    if (call.kind === "edit" || call.kind === "delete" || call.kind === "move") {
      const diffs = (call.content ?? []).flatMap((content) => content.type === "diff" ? [content] : []);
      const paths = [...new Set([...(call.locations ?? []).map((location) => location.path), ...diffs.map((diff) => diff.path)])];
      const absolute = (path: string) => isAbsolute(path) ? path : resolve(turn.cwd, path);
      return {
        type: "file_change_approval",
        detail: {
          reason: reason ?? call.title,
          changes: paths.map((path) => {
            const diff = diffs.find((item) => item.path === path);
            return { path: absolute(path), kind: call.kind === "edit" ? (diff && !diff.oldText ? "add" : "update") : call.kind, diff: diff ? contentText({ ...call, content: [diff] }) : undefined };
          }),
        },
        options: choices,
        raw: call,
      };
    }
    // Reading, fetching and the rest: shown to the owner as what the agent says it will do.
    return { type: "exec_command_approval", detail: { command: `${call.kind ?? "tool"}: ${call.title}`, cwd: turn.cwd, reason }, options: choices, raw: call };
  }
}

/** The model a status reports for an agent whose models are known only from a session: its own default. */
export const DEFAULT_MODEL = "default";

/** An engine's models, else its default as the one choice, so a chat can still be moved to it. */
export function modelsOr(models: EngineModel[], label: string): EngineModel[] {
  return models.length ? models : [{ id: DEFAULT_MODEL, name: `${label} (its default model)`, isDefault: true }];
}

/** Thinking levels, most first, as engines with a level option list them. */
const LEVELS = ["max", "xhigh", "high", "medium", "low", "minimal"];

/** "gemini-4-x-high" named "Gemini 4 X (High)": model "gemini-4-x" ("Gemini 4 X") at level "high". */
export function levelOf(model: { id: string; name: string }): { base: string; name: string; level: string } | undefined {
  const id = model.id.match(/^(.+)-([a-z]+)$/i);
  const name = model.name.match(/^(.+?)\s*\(([a-z]+)\)$/i);
  const level = id?.[2].toLowerCase();
  return level && LEVELS.includes(level) && name?.[2].toLowerCase() === level ? { base: id![1], name: name![1], level } : undefined;
}

/**
 * Some agents (Antigravity) offer one model per thinking level and no level
 * option. Those become one model with its levels, as the others are shown;
 * the chat's level picks the variant again when the turn is configured.
 * A model already carrying levels is left as it is.
 */
export function foldLevels(models: EngineModel[], current?: string, known: EngineModel[] = [], fresh = false): EngineModel[] {
  const groups = new Map<string, Array<{ model: EngineModel; level: string }>>();
  for (const model of models) {
    const found = !model.efforts?.length && levelOf(model);
    if (found) groups.set(found.base, [...(groups.get(found.base) ?? []), { model, level: found.level }]);
  }
  return models.flatMap((model): EngineModel[] => {
    const found = levelOf(model);
    const variants = found && groups.get(found.base);
    if (!found || !variants || variants.length < 2) return [model];
    if (variants[0].model !== model) return [];
    const efforts = variants.map((item) => item.level).sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b));
    // As for a level option (learn): a new session says the agent's default, otherwise the one learned before stands.
    const selected = variants.find((item) => item.model.id === current)?.level;
    const previous = known.find((item) => item.id === found.base)?.defaultEffort;
    const learned = previous && efforts.includes(previous) ? previous : undefined;
    const defaultEffort = (selected && (fresh || !learned) ? selected : learned)
      ?? variants.find((item) => item.model.isDefault)?.level ?? variants[0].level;
    return [{ id: found.base, name: found.name, isDefault: variants.some((item) => item.model.isDefault), efforts, defaultEffort }];
  });
}

/**
 * Sign-in finished once `signedIn` says so: checked every few seconds, for up
 * to ten minutes, until cancelled.
 */
export function waitForSignIn(signedIn: () => Promise<boolean>, what: string): { done: Promise<void>; cancel(): void } {
  let cancelled = false;
  const done = (async () => {
    const until = Date.now() + 10 * 60_000;
    while (!cancelled && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      if (await signedIn().catch(() => false)) return;
    }
    throw new Error(cancelled ? "Sign-in was cancelled." : `${what} did not finish in ten minutes.`);
  })();
  return { done, cancel: () => { cancelled = true; } };
}
