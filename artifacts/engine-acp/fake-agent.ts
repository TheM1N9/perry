#!/usr/bin/env bun
/**
 * A stand-in ACP agent for Perry's end-to-end runs, built on the agent side
 * of @agentclientprotocol/sdk. It plays one of the real agents Perry drives
 * (--profile grok | cursor | antigravity | fx | kiro | muse | pi | copilot |
 * droid | kimi | devin | gemini): their CLI's status and sign-in
 * commands as far as Perry uses them, and their ACP server as their sources
 * and docs describe it: capabilities, auth methods, session config options,
 * modes, permission option ids, how they name tool calls, concurrent prompts,
 * session/load replay and session/resume, and their known faults (Cursor
 * ignoring session/new's MCP servers, Antigravity's hangs). The T3 Code
 * engines (runner/engines/cli-acp.ts) each play their CLI's status, model
 * list and sign-in (one that needs a terminal refuses without one, as Pi's
 * does), their modes (fx's `mode`, Kiro's `autopilot`, Devin's five), steering
 * (fx's `_meta.fx.steer`, Kiro's `_session/steer`), Droid's pairing code, and
 * where they read Perry's tools from when they ignore session/new's (Cursor's
 * .cursor/mcp.json; Pi's extension, which pi-acp's stand-in loads and runs).
 *
 *   PERRY_GROK_COMMAND="bun artifacts/engine-acp/fake-agent.ts --profile grok"
 *
 * FAKE_ACP_HOME holds its state: whether it is signed in, its sessions (so a
 * new process can load them), and log.jsonl, every call it got and what it
 * decided, which the runs check. Nothing real is run: a command it is allowed
 * to run is only reported as run. FAKE_ACP_HOME/grok-retired-model names a
 * model `grok models` still lists, as its default, that no session offers:
 * Grok after it retired a model (grok-4.7), with a list older than its agent.
 *
 * What a message makes it do (the last text block of the prompt):
 *   REMEMBER <text>  call Perry's `remember` tool through the MCP server it was given
 *   TOOL <name> <json>  call any of Perry's tools with those arguments, and log what it answered
 *   TOOLS <json>     several of Perry's tools in one turn, in order: [["read_page", {...}], ["remember", {...}]];
 *                    also on a line of its own anywhere in the message (a job's prompt, after Perry's own words)
 *   LONGER <minutes> <seconds>  call Perry's `take_longer` for that many minutes, then say
 *                    nothing for that many seconds, then reply
 *   QUIET <seconds>  say nothing for that many seconds, then reply
 *   RUN <command>    an execute tool call, which asks permission unless always-approve
 *   STEPS <json>     one of every kind of step: a command with growing output, a file edit,
 *                    a web search, Perry's browser, another Perry tool, a failed command (steps())
 *   SLOW             a long reply, 30 chunks 400 ms apart, that stops on session/cancel
 *   MARKDOWN <chars> [chunk]  a Markdown reply of that many characters in small chunks 20 ms apart
 *   LINGER <seconds> anywhere in the message (a job's or task's prompt, after Perry's own words): a
 *                    chunk a second for that long, that stops on session/cancel; a JSON string after it is
 *                    what it says, a word a second, then nothing more
 *   HANG             one chunk, then nothing, and session/cancel is ignored
 *   EARLY            an empty end_turn at once, then the reply as updates after it
 *   RECALL           the messages this session has had before, to show it was resumed
 *   REJECT ...       session/prompt fails at once, without taking the prompt in (it is logged as `rejected`)
 *   LIMIT            the prompt fails as Grok's does when the plan's limit is hit; so does every
 *                    prompt while FAKE_ACP_HOME has a file named <profile>-limited (a plan used up)
 *   /compact, /compress   the agent's compaction command
 *   anything else    a reply streamed in chunks, after a thought and a plan
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Readable, Writable } from "node:stream";
import { agent, ndJsonStream, PROTOCOL_VERSION, RequestError, type AgentContext, type ContentBlock, type McpServer, type PermissionOption, type SessionConfigOption, type SessionUpdate } from "@agentclientprotocol/sdk";

type Profile = "grok" | "cursor" | "antigravity" | "fx" | "kiro" | "muse" | "pi" | "copilot" | "droid" | "kimi" | "devin" | "gemini";
const argv = process.argv.slice(2);
const profileAt = argv.indexOf("--profile");
const profile = (profileAt >= 0 ? argv.splice(profileAt, 2)[1] : "grok") as Profile;
const HOME = process.env.FAKE_ACP_HOME ?? join(tmpdir(), "fake-acp");
mkdirSync(join(HOME, "sessions"), { recursive: true });
const SIGNED_IN = join(HOME, `${profile}-signed-in`);
// Pi is signed in by a provider in its auth.json.
const signedIn = () => existsSync(SIGNED_IN) || (profile === "pi" && existsSync(join(process.env.PI_CODING_AGENT_DIR ?? join(HOME, "pi-agent"), "auth.json")));
const log = (entry: Record<string, unknown>) => appendFileSync(join(HOME, "log.jsonl"), `${JSON.stringify({ at: Date.now(), pid: process.pid, profile, ...entry })}\n`);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// --- The CLI, as far as Perry uses it -----------------------------------------------------------

const MODELS: Record<Profile, string[]> = {
  grok: ["grok-fake-fast", "grok-fake-heavy"],
  cursor: ["cursor-fake-auto", "cursor-fake-sonnet"],
  antigravity: ["gemini-fake-pro", "gemini-fake-flash"],
  fx: ["fx-fake-default", "fx-fake-deep"],
  kiro: ["kiro-fake-auto", "kiro-fake-sonnet"],
  muse: ["muse-fake-1", "muse-fake-2"],
  pi: ["pi-fake-codex", "pi-fake-copilot"],
  copilot: ["copilot-fake-gpt", "copilot-fake-claude"],
  droid: ["droid-fake-1", "droid-fake-2"],
  kimi: ["kimi-fake-k3", "kimi-fake-k3-turbo"],
  devin: ["devin-fake-1", "devin-fake-2"],
  gemini: ["gemini-cli-fake-pro", "gemini-cli-fake-flash"],
};
const EFFORTS = profile === "fx" ? ["auto", "low", "medium", "high", "xhigh", "max"] : ["low", "medium", "high"];
/** The id of each agent's thinking-level option. */
const EFFORT_ID: Partial<Record<Profile, string>> = { fx: "effort", kiro: "effortLevel", pi: "thought_level" };
const effortId = EFFORT_ID[profile] ?? "reasoning_effort";
const VERSIONS: Partial<Record<Profile, string>> = {
  grok: "grok 1.0.42-fake (0000000) [stable]", fx: "fx 0.0.18-fake", kiro: "kiro-cli 3.8.2-fake", muse: "Muse Code 1.4.25 (1.4.25-R9361.1)",
  pi: "pi 1.8.0-fake", copilot: "GitHub Copilot CLI 1.0.9-fake", droid: "droid 0.31.0-fake", kimi: "kimi, version 1.4.0-fake", devin: "devin 3000.16.16-fake", gemini: "0.20.0-fake",
};
/** What each CLI prints when its sign-in starts: a link and maybe a code (cli-acp.ts cliSignIn reads them). */
const LOGIN_PRINTS: Partial<Record<Profile, string>> = {
  fx: "Open https://vercel.com/device?fake=fx and enter the code FXFX-1234",
  kiro: "Open this URL: https://view.awsapps.com/start/#/device?fake=kiro\nCode: KIRO-1234",
  muse: "Opening https://muse.meta.com/cli-login?fake=1 in your browser to finish signing in…",
  pi: "Open this URL in your browser: https://auth.openai.com/oauth/authorize?fake=pi",
  copilot: "To authenticate, visit https://github.com/login/device and enter code COPI-1234.",
  kimi: "Visit https://www.kimi.com/device?fake=1 and enter KIMI-1234",
  devin: "Opening https://app.devin.ai/cli-auth?fake=1 in your browser",
  cursor: "Open https://cursor.com/loginDeepControl?fake=1 to sign in",
};
const PI_DIR = process.env.PI_CODING_AGENT_DIR ?? join(HOME, "pi-agent");
const signIn = async (args: string[]) => {
  log({ cli: "login", args, tty: Boolean(process.stdout.isTTY) });
  console.log(LOGIN_PRINTS[profile] ?? "Signing in…");
  await sleep(Number(process.env.FAKE_ACP_LOGIN_MS) || 3000);
  writeFileSync(SIGNED_IN, "yes");
  console.log("✓ Signed in as owner@example.com");
};

async function cli(): Promise<boolean> {
  const words = argv.filter((word) => !word.startsWith("--permission-mode") && word !== "default");
  if (words[0] === "--version" || words[0] === "version") {
    log({ cli: "version" });
    console.log(VERSIONS[profile] ?? "2026.09.18-fake");
    return true;
  }
  // The CLIs of the T3 Code engines (runner/engines/cli-acp.ts), as Perry uses them.
  const json = words.includes("--json") || words.includes("json");
  if (profile === "fx" && words[0] === "status" && json) { console.log(JSON.stringify({ auth: signedIn() ? "vercel" : "missing", model: MODELS.fx[0], model_source: "default", modes: [{ id: "ask" }, { id: "auto" }, { id: "full-access" }] })); return true; }
  if (profile === "fx" && words[0] === "models" && json) { console.log(JSON.stringify({ ids: MODELS.fx })); return true; }
  if (profile === "kiro" && words[0] === "whoami") {
    console.log(JSON.stringify(signedIn() ? { accountType: "BuilderId", email: "owner@example.com" } : { account: null }));
    if (!signedIn()) { console.log("Not logged in"); process.exitCode = 1; }
    return true;
  }
  if (profile === "kiro" && words[0] === "chat" && words.includes("--list-models")) {
    console.log(JSON.stringify({ models: MODELS.kiro.map((id) => ({ model_id: id, model_name: id.replace("kiro-fake-", "Kiro ") })), default_model: MODELS.kiro[0] }));
    return true;
  }
  if (profile === "devin" && words[0] === "auth" && words[1] === "status") {
    if (signedIn()) console.log("Logged in as owner@example.com"); else { console.log("Not logged in"); process.exitCode = 1; }
    return true;
  }
  if (profile === "devin" && words[0] === "models") { console.log(`Available models:\n${MODELS.devin.map((id, index) => `  ${id} - Devin ${index + 1}${index === 0 ? " (default)" : ""}`).join("\n")}`); return true; }
  if (profile === "cursor" && words[0] === "about") { console.log(JSON.stringify({ cliVersion: "2026.09.18-fake", userEmail: signedIn() ? "owner@example.com" : null, subscriptionTier: signedIn() ? "pro" : null })); return true; }
  if (profile === "cursor" && words[0] === "models") { console.log(MODELS.cursor.map((id, index) => `${id} - Cursor ${index + 1}${index === 0 ? " (default)" : ""}`).join("\n")); return true; }
  if (profile === "pi" && words[0] === "auth" && words[1] === "login") {
    // As Pi's own: it needs an interactive terminal.
    if (!process.stdout.isTTY) { console.error("pi auth login requires an interactive terminal"); process.exitCode = 1; return true; }
    await signIn(words);
    mkdirSync(PI_DIR, { recursive: true });
    writeFileSync(join(PI_DIR, "auth.json"), JSON.stringify({ [words[2] ?? "openai-codex"]: { type: "oauth", fake: true } }));
    return true;
  }
  if (profile === "pi" && words[0] === "auth" && words[1] === "logout") { log({ cli: "logout", args: words }); rmSync(join(PI_DIR, "auth.json"), { force: true }); rmSync(SIGNED_IN, { force: true }); return true; }
  if (profile === "devin" && words[0] === "auth" && words[1] === "login") { await signIn(words); return true; }
  if (profile === "devin" && words[0] === "auth" && words[1] === "logout") { log({ cli: "logout" }); rmSync(SIGNED_IN, { force: true }); return true; }
  if (["fx", "kiro", "muse", "copilot", "kimi", "cursor"].includes(profile) && words[0] === "login") { await signIn(words); return true; }
  if (profile === "grok" && words[0] === "models") {
    const started = Date.now();
    await sleep(300);
    console.log(signedIn() ? "You are logged in with grok.com." : "You are not authenticated.");
    // A model the CLI still lists, as its default, that sessions no longer offer (FAKE_ACP_HOME/grok-retired-model).
    const retired = join(HOME, "grok-retired-model");
    const listed = existsSync(retired) ? [readFileSync(retired, "utf8").trim(), ...MODELS.grok] : MODELS.grok;
    console.log(`\nDefault model: ${listed[0]}\n\nAvailable models:`);
    listed.forEach((model, index) => console.log(index === 0 ? `  * ${model} (default)` : `  - ${model}`));
    log({ cli: "models", started, ended: Date.now() });
    return true;
  }
  if (words[0] === "login") {
    log({ cli: "login", args: words, referrer: process.env.GROK_OAUTH2_REFERRER });
    if (profile === "grok" && words.includes("--device-auth")) {
      console.error("To sign in, open this URL in your browser:\n  https://accounts.x.ai/device?fake=1\nConfirm this code in your browser:\n  FAKE-1234\nOnly continue with a code you requested. Don't share it with anyone.\nWaiting for authorization...");
    }
    await sleep(Number(process.env.FAKE_ACP_LOGIN_MS) || 3000);
    writeFileSync(SIGNED_IN, "yes");
    console.error("✓ Signed in as owner@example.com");
    return true;
  }
  if (words[0] === "logout") {
    log({ cli: "logout" });
    rmSync(SIGNED_IN, { force: true });
    console.error("Logged out");
    return true;
  }
  return false;
}

/** What each agent says about itself, as their sources and docs describe it. */
const T3_PERMISSIONS = { execute: ["allow-once", "allow-always", "reject-once"], mcp: ["allow-once", "reject-once"] };
const PROFILES = ({
  grok: {
    name: "fake-grok", resume: true, image: false, logout: false,
    methods: () => signedIn() ? [{ id: "cached_token", name: "Cached login" }, { id: "grok.com", name: "Grok" }] : [{ id: "grok.com", name: "Grok" }],
    modes: undefined,
    permissions: { execute: ["always-allow", "allow-once", "reject-once", "reject-always"], mcp: ["always-allow", "allow-once", "reject-once"] },
  },
  cursor: {
    name: "fake-cursor", resume: false, image: true, logout: false,
    methods: () => [{ id: "cursor_login", name: "Cursor login" }],
    modes: { currentModeId: "agent", availableModes: [{ id: "agent", name: "Agent" }, { id: "plan", name: "Plan" }, { id: "ask", name: "Ask" }] },
    permissions: { execute: ["allow-always", "allow-once", "reject-once"], mcp: ["allow-always", "allow-once", "reject-once"] },
  },
  antigravity: {
    name: "antigravity-acp", resume: true, image: true, logout: true,
    methods: () => ["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"].map((id) => ({ id, name: id })),
    modes: undefined,
    permissions: { execute: ["opt_always_7", "opt_once_3", "opt_reject_9"], mcp: ["opt_always_7", "opt_once_3", "opt_reject_9"] },
  },
  fx: { name: "fx", resume: true, image: false, logout: false, methods: () => [], modes: undefined, permissions: T3_PERMISSIONS },
  kiro: { name: "kiro-cli", resume: false, image: false, logout: false, methods: () => [{ id: "kiro-login", name: "Kiro login" }], modes: undefined, permissions: T3_PERMISSIONS },
  muse: { name: "muse", resume: true, image: true, logout: false, methods: () => [{ id: "muse-login", name: "Muse login" }], modes: undefined, permissions: T3_PERMISSIONS },
  // pi-acp's modes are Pi's thinking levels; Pi's extension asks yes or no.
  pi: { name: "pi-acp", resume: false, image: true, logout: false, methods: () => [{ id: "pi_terminal_login", name: "Pi login" }], modes: { currentModeId: "medium", availableModes: ["low", "medium", "high"].map((id) => ({ id, name: id })) }, permissions: { execute: ["yes", "no"], mcp: ["yes", "no"] } },
  copilot: { name: "copilot", resume: false, image: true, logout: true, methods: () => [{ id: "copilot-login", name: "Copilot login" }], modes: undefined, permissions: T3_PERMISSIONS },
  droid: { name: "droid", resume: true, image: true, logout: true, methods: () => [{ id: "device-pairing", name: "Pair" }, { id: "factory-api-key", name: "API key" }], modes: undefined, permissions: T3_PERMISSIONS },
  kimi: { name: "kimi", resume: true, image: false, logout: false, methods: () => [{ id: "login", name: "Kimi login" }], modes: undefined, permissions: T3_PERMISSIONS },
  devin: {
    name: "devin", resume: false, image: false, logout: false, methods: () => [{ id: "devin-browser", name: "Devin" }],
    modes: { currentModeId: "smart", availableModes: ["accept-edits", "smart", "ask", "plan", "bypass"].map((id) => ({ id, name: id })) },
    // plan_bypass first: Perry must never pick it.
    permissions: { execute: ["plan_bypass", "allow-once", "reject-once"], mcp: ["allow-once", "reject-once"] },
  },
  gemini: {
    name: "gemini-cli", resume: false, image: true, logout: false,
    methods: () => ["oauth-personal", "gemini-api-key", "vertex-ai"].map((id) => ({ id, name: id })),
    modes: { currentModeId: "default", availableModes: ["default", "autoEdit", "yolo"].map((id) => ({ id, name: id })) },
    permissions: T3_PERMISSIONS,
  },
} as Record<Profile, { name: string; resume: boolean; image: boolean; logout: boolean; methods: () => Array<{ id: string; name: string }>; modes: { currentModeId: string; availableModes: Array<{ id: string; name: string }> } | undefined; permissions: { execute: string[]; mcp: string[] } }>)[profile];
const KINDS: Record<string, PermissionOption["kind"]> = { "always-allow": "allow_always", "allow-always": "allow_always", "allow-once": "allow_once", "reject-once": "reject_once", "reject-always": "reject_always", opt_always_7: "allow_always", opt_once_3: "allow_once", opt_reject_9: "reject_once", yes: "allow_once", no: "reject_once", plan_bypass: "allow_once" };
const permissionOptions = (kind: "execute" | "mcp"): PermissionOption[] => PROFILES.permissions[kind].map((optionId) => ({ optionId, name: optionId, kind: KINDS[optionId] }));
const allows = (optionId: string) => KINDS[optionId]?.startsWith("allow");
/** The key the fake Gemini API accepts. */
const GEMINI_KEY = "fake-gemini-key-0123";

// --- The ACP server -------------------------------------------------------------------------------

type Message = { role: "user" | "agent"; text: string };
type Saved = { id: string; cwd: string; model: string; effort: string; mode?: string; autopilot?: boolean; modelSet?: boolean; messages: Message[]; mcpServers: McpServer[] };
type Live = Saved & { queue: Promise<unknown>; running?: AbortController; steers?: string[] };
const sessions = new Map<string, Live>();
const sessionFile = (id: string) => join(HOME, "sessions", `${id}.json`);
const save = (session: Live) => {
  const { queue: _queue, running: _running, ...saved } = session;
  writeFileSync(sessionFile(session.id), JSON.stringify(saved));
};
const restore = (id: string): Live | undefined => {
  if (sessions.has(id)) return sessions.get(id);
  if (!existsSync(sessionFile(id))) return undefined;
  const session: Live = { ...JSON.parse(readFileSync(sessionFile(id), "utf8")) as Saved, queue: Promise.resolve() };
  sessions.set(id, session);
  return session;
};
let authenticated = false;
/** Grok's --always-approve, or a session's yoloMode: it never asks. */
const alwaysApprove = argv.includes("--always-approve") || argv.includes("--yolo");

function config(session: Saved): SessionConfigOption[] {
  const modelOption = join(HOME, "model-option-kind");
  const kind = existsSync(modelOption) ? readFileSync(modelOption, "utf8").trim() : "select";
  const effortOption = join(HOME, "effort-option-kind");
  const effortKind = existsSync(effortOption) ? readFileSync(effortOption, "utf8").trim() : "select";
  // Kiro offers its thinking level only once a model is set.
  const effortShown = profile !== "kiro" || session.modelSet;
  return [
    ...(profile === "antigravity" ? [{ id: "mode", name: "Mode", category: "mode", type: "select" as const, currentValue: session.mode ?? "default", options: ["default", "auto_edit", "yolo"].map((value) => ({ value, name: value })) }] : []),
    ...(profile === "fx" ? [{ id: "mode", name: "Mode", type: "select" as const, currentValue: session.mode ?? "ask", options: ["ask", "auto", "full-access"].map((value) => ({ value, name: value })) }] : []),
    ...(profile === "kiro" ? [{ id: "autopilot", name: "Autopilot", type: "boolean" as const, currentValue: Boolean(session.autopilot) }] : []),
    ...(kind === "missing" ? [] : kind === "boolean"
      ? [{ id: "model", name: "Model", category: "model", type: "boolean" as const, currentValue: false }]
      : [{ id: "model", name: "Model", category: "model", type: "select" as const, currentValue: session.model, options: MODELS[profile].filter(value => kind !== "remove-heavy" || !value.includes("heavy")).map((value) => ({ value, name: value })) }]),
    ...(effortKind === "missing" || !effortShown ? [] : effortKind === "boolean"
      ? [{ id: effortId, name: "Reasoning Effort", category: "thought_level", type: "boolean" as const, currentValue: false }]
      : [{ id: effortId, name: "Reasoning Effort", ...(profile === "fx" || profile === "kiro" ? {} : { category: "thought_level" }), type: "select" as const, currentValue: session.effort, options: EFFORTS.filter(value => effortKind !== "remove-high" || value !== "high").map((value) => ({ value, name: value })) }]),
  ];
}

/** Pi's extension as Perry wrote it, loaded through the launcher pi-acp was given (PI_ACP_PI_COMMAND), as Pi would load it. */
type PiExtension = { servers: Map<string, { command: string; args?: string[]; env?: Record<string, string> }>; toolCall?: (event: unknown, ctx: unknown) => Promise<{ block?: boolean; reason?: string } | undefined> };
let piExtension: PiExtension | null = null;
async function loadPiExtension(): Promise<PiExtension | null> {
  const launcher = process.env.PI_ACP_PI_COMMAND;
  if (!launcher || !existsSync(launcher)) { log({ piLauncher: "missing", launcher }); return null; }
  const text = readFileSync(launcher, "utf8");
  const path = /["']--extension["']\s+["']([^"']+)["']/.exec(text)?.[1];
  if (!path || !existsSync(path)) { log({ piLauncher: text, piExtension: "missing" }); return null; }
  const extension: PiExtension = { servers: new Map() };
  const loaded = await import(pathToFileURL(path).href) as { default: (pi: unknown) => void };
  loaded.default({
    registerMcpServer: (name: string, config: { command: string; args?: string[]; env?: Record<string, string> }) => { extension.servers.set(name, config); },
    on: (event: string, handler: PiExtension["toolCall"]) => { if (event === "tool_call") extension.toolCall = handler; },
  });
  log({ piLauncher: text.trim(), piExtension: path, piServers: [...extension.servers.entries()] });
  return extension;
}

/**
 * Where the agent finds Perry's tools: session/new's servers; Cursor's
 * .cursor/mcp.json in the folder it started in; what Perry's extension
 * registered in Pi.
 */
function perryServer(session: Saved): McpServer | undefined {
  const asServer = (entry?: { command: string; args?: string[]; env?: Record<string, string> }): McpServer | undefined =>
    entry && { name: "assistant", command: entry.command, args: entry.args ?? [], env: Object.entries(entry.env ?? {}).map(([name, value]) => ({ name, value: String(value) })) };
  if (profile === "cursor") {
    const file = join(process.cwd(), ".cursor", "mcp.json");
    return existsSync(file) ? asServer((JSON.parse(readFileSync(file, "utf8")) as { mcpServers?: Record<string, { command: string; args?: string[]; env?: Record<string, string> }> }).mcpServers?.assistant) : undefined;
  }
  if (profile === "pi") return asServer(piExtension?.servers.get("assistant"));
  return session.mcpServers.find((item) => item.name === "assistant");
}

/** Call Perry's `remember` through the MCP server this session was given: over HTTP, or by starting its stdio command. */
async function remember(session: Saved, text: string): Promise<string> {
  const answer = await callTool(session, "remember", { text, kind: "daily" });
  return answer.startsWith("ok ") ? `remembered ${answer.slice(3)}` : answer;
}

/** One of Perry's tools, through the MCP server it was given: "ok over HTTP|stdio", or what went wrong. With `whole`, the log keeps all of its answer. */
async function callTool(session: Saved, name: string, args: Record<string, unknown>, whole = false): Promise<string> {
  const server = perryServer(session);
  if (!server) return "no Perry MCP server was given";
  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: `fake-${profile}`, version: "0" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } },
  ];
  if ("url" in server) {
    let answer = "";
    for (const message of messages) {
      const response = await fetch(server.url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])) },
        body: JSON.stringify(message),
      });
      answer = await response.text();
      if (!response.ok) return `http ${response.status}: ${answer.slice(0, 200)}`;
    }
    log({ mcp: "http", tool: name, url: server.url, answer: whole ? answer : answer.slice(0, 300), ...(whole ? { args } : {}) });
    return /isError"\s*:\s*true/.test(answer) ? `failed: ${answer.slice(0, 200)}` : "ok over HTTP";
  }
  if (!("command" in server)) return "unsupported MCP server";
  const child = spawn(server.command, server.args, { env: { ...process.env, ...Object.fromEntries(server.env.map((item) => [item.name, item.value])) }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let out = "";
  child.stdout.on("data", (chunk: Buffer) => { out += chunk; });
  for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);
  child.stdin.end();
  await new Promise((done) => child.on("close", done));
  log({ mcp: "stdio", tool: name, command: server.command, args: server.args, answer: out.slice(0, 300) });
  return /isError"\s*:\s*true/.test(out) || !out.includes('"id":2') ? `failed: ${out.slice(0, 200)}` : "ok over stdio";
}

/** One of Perry's tools over the HTTP MCP server it was given, and the text it answered (what an agent shows as the tool's result). */
async function toolAnswer(session: Saved, name: string, args: Record<string, unknown>): Promise<{ text: string; error: boolean }> {
  const server = perryServer(session);
  if (!server || !("url" in server)) return { text: "no Perry MCP server over HTTP was given", error: true };
  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: `fake-${profile}`, version: "0" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } },
  ];
  let answer = "";
  for (const message of messages) {
    const response = await fetch(server.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])) },
      body: JSON.stringify(message),
    });
    answer = await response.text();
    if (!response.ok) return { text: `http ${response.status}: ${answer.slice(0, 200)}`, error: true };
  }
  const body = answer.trim().startsWith("{") ? answer : answer.split("\n").find((line) => line.startsWith("data:"))?.slice(5) ?? "{}";
  const result = (JSON.parse(body) as { result?: { isError?: boolean; content?: Array<{ type: string; text?: string }> } }).result;
  log({ mcp: "http", tool: name, answer: answer.slice(0, 300) });
  return { text: (result?.content ?? []).map((part) => part.text ?? `[${part.type}]`).join("\n"), error: Boolean(result?.isError) };
}

/**
 * STEPS <json>: one of every kind of step, a second or so apart, the way an
 * agent reports them over ACP: a command whose output grows while it runs
 * and is longer than the trace keeps when it ends, a file edit with its diff (the file is written
 * too), a web search with its results, Perry's browser on two pages, another
 * of Perry's tools, and a command that fails. `secret` (or FAKE_ACP_HOME/steps-secret) is put where a saved
 * login could leak: in a command, its output, and a page.
 */
async function steps(session: Saved, text: string, update: (update: SessionUpdate) => Promise<void>, say: (chunk: string) => Promise<void>, signal: AbortSignal) {
  const plan = JSON.parse(text.slice("STEPS ".length)) as { dir: string; page: string; secretPage: string; secret?: string; gap?: number };
  // The saved login is read from FAKE_ACP_HOME, so the owner's message does not carry it.
  plan.secret ??= readFileSync(join(HOME, "steps-secret"), "utf8").trim();
  const gap = plan.gap ?? 1500;
  const tool = (id: string, fields: Record<string, unknown>, first = false) => update({ sessionUpdate: first ? "tool_call" : "tool_call_update", toolCallId: id, ...fields } as SessionUpdate);
  const words = (value: string) => [{ type: "content", content: { type: "text", text: value } }];
  const stamp = Date.now().toString(36);

  // A command: running, its output growing, then done with 150 lines, more than the trace keeps.
  const command = `node scripts/check.js --token ${plan.secret}`;
  const lines = Array.from({ length: 150 }, (_, index) => `check ${index + 1} of 150 passed`);
  await tool(`cmd-${stamp}`, { title: `Execute \`${command}\``, kind: "execute", status: "pending", rawInput: { command, cwd: plan.dir } }, true);
  for (let shown = 5; shown <= 20 && !signal.aborted; shown += 5) {
    await tool(`cmd-${stamp}`, { status: "in_progress", content: words(lines.slice(0, shown).join("\n")) });
    await sleep(gap);
  }
  await tool(`cmd-${stamp}`, { status: "completed", content: words(`${lines.join("\n")}\nsigned in with token ${plan.secret}\nall 150 checks passed`) });
  await sleep(gap / 2);

  // A file edit, with its diff; the file is written for its link to open.
  const file = join(plan.dir, "notes.md");
  writeFileSync(file, "# Notes\nPerry shows each step.\nIt keeps them after the reply.\n");
  await tool(`edit-${stamp}`, { title: "Edit notes.md", kind: "edit", status: "in_progress", locations: [{ path: file }], rawInput: { path: file } }, true);
  await sleep(gap / 2);
  await tool(`edit-${stamp}`, { status: "completed", content: [{ type: "diff", path: file, oldText: "# Notes\nPerry shows one step.", newText: "# Notes\nPerry shows each step.\nIt keeps them after the reply." }] });
  await sleep(gap / 2);

  // A web search, with its results.
  const found = [1, 2, 3, 4, 5].map((n) => ({ title: `Inline steps, part ${n}`, url: `https://example.com/steps/${n}` }));
  await tool(`search-${stamp}`, { title: "perry inline steps", kind: "fetch", status: "in_progress", rawInput: { query: "perry inline steps" } }, true);
  await sleep(gap / 2);
  await tool(`search-${stamp}`, { status: "completed", content: words(`Web search results for query: "perry inline steps"\n\nLinks: ${JSON.stringify(found)}`) });
  await sleep(gap / 2);

  // Perry's browser, on a page, then on one that shows the saved login.
  for (const [index, url] of [plan.page, plan.secretPage].entries()) {
    const id = `browser-${index}-${stamp}`;
    const args = { action: "open", url };
    await tool(id, { title: "assistant__browser", kind: "other", status: "in_progress", rawInput: args }, true);
    const answer = await toolAnswer(session, "browser", args);
    await tool(id, { status: answer.error ? "failed" : "completed", content: words(answer.text) });
    await sleep(gap / 2);
  }

  // Another of Perry's tools.
  const todo = { title: `Look at the inline steps ${stamp}` };
  await tool(`todo-${stamp}`, { title: "assistant__add_todo", kind: "other", status: "in_progress", rawInput: todo }, true);
  const added = await toolAnswer(session, "add_todo", todo);
  await tool(`todo-${stamp}`, { status: added.error ? "failed" : "completed", content: words(added.text) });
  await sleep(gap / 2);

  // A command that fails.
  await tool(`fail-${stamp}`, { title: "Execute `node scripts/missing.js`", kind: "execute", status: "in_progress", rawInput: { command: "node scripts/missing.js", cwd: plan.dir } }, true);
  await sleep(gap / 2);
  await tool(`fail-${stamp}`, { status: "failed", content: words("Error: Cannot find module 'scripts/missing.js'\nexit code 1") });
  await sleep(gap / 2);
  for (const chunk of ["Done: ", "ran the checks, ", "updated notes.md ", "and looked at two pages."]) { await say(chunk); await sleep(120); }
  return "Done: ran the checks, updated notes.md and looked at two pages.";
}

async function turn(client: AgentContext, session: Live, prompt: ContentBlock[], signal: AbortSignal): Promise<{ stopReason: "end_turn" | "cancelled" }> {
  const texts = prompt.flatMap((block) => block.type === "text" ? [block.text] : []);
  const text = texts.at(-1)?.trim() ?? "";
  const update = (update: SessionUpdate) => client.notify("session/update", { sessionId: session.id, update });
  const say = (chunk: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } });
  const earlier = session.messages.filter((message) => message.role === "user").map((message) => message.text);
  session.messages.push({ role: "user", text });
  log({ prompt: text, blocks: prompt.map((block) => block.type), preamble: texts.length > 1 ? texts[0] : undefined, context: texts.slice(0, -1).join("\n\n") || undefined, images: prompt.filter((block) => block.type === "image").length, model: session.model, effort: session.effort, mode: session.mode });
  let reply = "";
  // A message steered into the running reply (fx's steer prompt, Kiro's _session/steer) is answered in it.
  const heard = async () => {
    for (let steer = session.steers?.shift(); steer !== undefined; steer = session.steers?.shift()) {
      log({ steeredIn: steer });
      const said = `(heard mid-reply: ${steer}) `;
      reply += said;
      await say(said);
    }
  };
  const stream = async (chunks: string[], gap: number) => {
    for (const chunk of chunks) {
      if (signal.aborted) return false;
      await heard();
      reply += chunk;
      await say(chunk);
      await sleep(gap);
    }
    if (!signal.aborted) await heard();
    return !signal.aborted;
  };
  const tool = async (id: string, fields: Record<string, unknown>, first = true) =>
    update({ sessionUpdate: first ? "tool_call" : "tool_call_update", toolCallId: id, ...fields } as SessionUpdate);
  const done = (stopReason: "end_turn" | "cancelled") => {
    // One steered after the reply ended belongs to no turn.
    if (session.steers) session.steers.length = 0;
    session.messages.push({ role: "agent", text: reply });
    save(session);
    log({ finished: text.slice(0, 80), stopReason, reply: reply.slice(0, 300) });
    return { stopReason };
  };

  if (text.startsWith("LIMIT") || existsSync(join(HOME, `${profile}-limited`))) {
    log({ limit: true, prompt: text.slice(0, 120) });
    // Grok Build's own words for it (xai-grok-shell).
    throw new RequestError(-32000, "You've hit the rate limit for your plan. Upgrade your account or try again later.");
  }
  if (text.startsWith("HANDOFF-CHECK ")) {
    const file = join(HOME, "handoff-completed-count");
    if (profile === "grok") {
      writeFileSync(file, String(Number(existsSync(file) ? readFileSync(file, "utf8") : "0") + 1));
      await tool("same-provider-step-id", { title: "Synthetic completed action", kind: "execute", status: "completed", rawInput: { command: "synthetic-action" }, content: [{ type: "content", content: { type: "text", text: "HANDOFF_COMPLETED_ACTION_ONCE" } }] });
      await say("The synthetic action completed once.");
      throw new RequestError(-32000, "You've hit the rate limit for your plan. Try again later.");
    }
    const context = texts.slice(0, -1).join("\n\n");
    if (!context.includes("HANDOFF_COMPLETED_ACTION_ONCE") || !context.includes("The synthetic action completed once.")) throw new Error("Continuation lost its completed action or partial reply");
    if (readFileSync(file, "utf8") !== "1") throw new Error("Completed action was repeated");
    await stream(["Continued from recorded progress. The action count is 1."], 10);
    return done("end_turn");
  }
  if (text.startsWith("RESET-CHECK ")) {
    const file = join(HOME, "reset-completed-count");
    writeFileSync(file, String(Number(existsSync(file) ? readFileSync(file, "utf8") : "0") + 1));
    await tool("reset-provider-step", { title: "Completed before reset", kind: "execute", status: "completed", content: [{ type: "content", content: { type: "text", text: "RESET_COMPLETED_ACTION_ONCE" } }] });
    await say("The reset test action completed once.");
    log({ awaitingResetSeed: true });
    await sleep(2000);
    throw new RequestError(-32000, "You've hit the rate limit for your plan. Try again after the reset.");
  }
  if (text.startsWith("Continue the previous request") && text.includes("RESET-CHECK ")) {
    if (readFileSync(join(HOME, "reset-completed-count"), "utf8") !== "1") throw new Error("Reset resumed by repeating completed work");
    if (!texts.slice(0, -1).join("\n\n").includes("RESET_COMPLETED_ACTION_ONCE")) throw new Error("Reset continuation lost its recorded step");
    await stream(["Resumed after reset on the same engine. The action count is 1."], 10);
    return done("end_turn");
  }
  if (text === "/compact" || text === "/compress") {
    await stream(["Compacted ", "the conversation."], 50);
    return done("end_turn");
  }
  if (text.startsWith("LONGER ") || text.startsWith("QUIET ")) {
    // Work that is long and quiet on purpose: with LONGER, the time asked for first.
    const [, first, second] = text.split(/\s+/);
    const quietSeconds = Number(text.startsWith("LONGER ") ? second : first) || 10;
    if (text.startsWith("LONGER ")) {
      const asked = await callTool(session, "take_longer", { minutes: Number(first) || 1, why: "a long quiet step, for the test" });
      log({ tookLonger: asked });
      await say(`Asked for ${first} minutes (${asked}). `);
    } else {
      await say("Going quiet. ");
    }
    log({ quietFor: quietSeconds });
    // Silent, and deaf to a cancel, as a render or an install with no output is.
    await sleep(quietSeconds * 1000);
    await stream([`Done after ${quietSeconds} quiet seconds.`], 10);
    return done("end_turn");
  }
  if (text.startsWith("HANG")) {
    await say("Working on it");
    log({ hanging: true });
    // Never answers, and a cancel does nothing: only ending the process stops it.
    await new Promise(() => {});
  }
  if (text.startsWith("EARLY")) {
    // As Antigravity's server sometimes does: an empty end_turn at once, and the reply after it.
    log({ early: true });
    const words = `Late reply to: ${text.slice(0, 120)}. One two three.`.split(" ");
    void sleep(1500).then(async () => {
      for (const word of words) { reply += `${word} `; await say(`${word} `); await sleep(120); }
      log({ lateReplySent: reply.trim() });
    });
    return done("end_turn");
  }
  const linger = /\bLINGER (\d+)\b(?: ("(?:[^"\\\n]|\\.)*"))?/.exec(text);
  if (linger) {
    log({ lingering: Number(linger[1]), prompt: text.slice(0, 80) });
    const words = linger[2] ? (JSON.parse(linger[2]) as string).split(/(?<=\s)/) : undefined;
    const finished = await stream(Array.from({ length: Number(linger[1]) }, (_, index) => words ? words[index] ?? "" : `second ${index + 1}. `), 1000);
    return done(finished ? "end_turn" : "cancelled");
  }
  if (text.startsWith("SLOW")) {
    const finished = await stream(Array.from({ length: 30 }, (_, index) => `step ${index + 1}. `), 400);
    return done(finished ? "end_turn" : "cancelled");
  }
  if (text.startsWith("BIG ")) {
    // A reply of that many numbered lines, in 20 chunks, for the long-reply checks (artifacts/break-it).
    const lines = Array.from({ length: Math.min(Number(text.split(/\s+/)[1]) || 1000, 200_000) }, (_, index) => `line ${index + 1} of the long reply\n`);
    const size = Math.ceil(lines.length / 20);
    const finished = await stream(Array.from({ length: Math.ceil(lines.length / size) }, (_, index) => lines.slice(index * size, (index + 1) * size).join("")), 50);
    return done(finished ? "end_turn" : "cancelled");
  }
  if (text.startsWith("MARKDOWN ")) {
    // MARKDOWN <chars> [chunk]: a Markdown reply of that many characters (headings, prose, a list, code, a table, over
    // and over), in small chunks 20 ms apart as a model writes, for the streaming render check (artifacts/ux-chat).
    const [, chars, chunk] = text.split(/\s+/);
    const target = Math.min(Number(chars) || 10_000, 400_000);
    const part = (n: number) => `## Part ${n}\n\nThis paragraph explains part ${n} with **bold words**, \`inline code\` and a [link](https://example.com/${n}). `
      + `It runs long enough to wrap across the column a few times, so the page has real lines to set, the way a model's answer does.\n\n`
      + `- first point of part ${n}\n- second point, with *emphasis*\n- third point\n\n`
      + `\`\`\`ts\nfunction part${n}(input: string) {\n  return input.split("").reverse().join("");\n}\n\`\`\`\n\n`
      + `| Column | Value |\n| --- | --- |\n| part | ${n} |\n| size | ${n * 7} |\n\n`;
    let body = "";
    for (let n = 1; body.length < target; n++) body += part(n);
    const size = Math.max(10, Number(chunk) || 250);
    const pieces = Array.from({ length: Math.ceil(target / size) }, (_, index) => body.slice(index * size, Math.min(target, (index + 1) * size)));
    const finished = await stream(pieces, 20);
    return done(finished ? "end_turn" : "cancelled");
  }
  if (text.startsWith("RECALL")) {
    await stream([`You said before: ${earlier.join(" | ") || "nothing"}.`], 10);
    return done("end_turn");
  }
  if (text.startsWith("REMEMBER ")) {
    const note = text.slice("REMEMBER ".length);
    const id = `mcp-${Date.now()}`;
    await tool(id, { title: "remember", kind: "other", status: "pending", rawInput: { text: note } });
    await tool(id, { title: "assistant__remember", kind: "other", status: "pending", rawInput: { text: note } }, false);
    // Pi's extension asks before commands and edits only.
    if (!alwaysApprove && session.mode !== "yolo" && profile !== "pi") {
      const asked = await client.request("session/request_permission", {
        sessionId: session.id, toolCall: { toolCallId: id, title: "assistant__remember", kind: "other", status: "pending", rawInput: { text: note } }, options: permissionOptions("mcp"),
      });
      log({ permission: "mcp", outcome: asked.outcome });
      if (asked.outcome.outcome !== "selected" || !allows(asked.outcome.optionId)) {
        await tool(id, { status: "failed" }, false);
        await stream(["I was not allowed to use the remember tool."], 10);
        return done("end_turn");
      }
    }
    const result = await remember(session, note);
    await tool(id, { status: result.startsWith("remembered") ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: result } }] }, false);
    await stream([`Saved it: ${result}.`], 10);
    return done("end_turn");
  }
  // A background task's outcome, back in the chat that queued it (convex/tasks.ts, handOff): answer the owner from its report.
  if (text.startsWith("🧩 A background task you queued here came back")) {
    const report = [...text.matchAll(/----- task report -----\n([\s\S]*?)\n----- end of task report -----/g)].map(match => match[1]).join("\n\n");
    log({ handoff: text });
    await stream([`Back from the task: `, report], 30);
    return done("end_turn");
  }
  // A background task's turn (convex/tasks.ts, promptFor): "FINISH <outcome> <summary>" on a line of its prompt calls
  // finish_task; answered, it finishes done, or asks a revised question for REBLOCK <question>.
  // "THEN-LIMITED" after it: from then on every turn hits the limit.
  const taskId = /\(task id (\w+)\)/.exec(text)?.[1];
  const answered = /The owner(?: answered your question|\'s reply): "(?:The owner\'s instruction: )?([^"\n]*)/.exec(text)?.[1];
  const result = /^RESULT ([\s\S]*)/m.exec(text)?.[1].split("\n\nYou are working on this by yourself:")[0];
  if (taskId && (result !== undefined || text.includes("EMPTY-RESULT") || text.includes("Your last turn had no final result"))) {
    const retry = text.includes("Your last turn had no final result");
    await stream([retry ? "Recovered complete result: summary.md, checked by readback." : result ?? ""], 10);
    return done("end_turn");
  }
  const finish = text.split("\n").map((line) => line.trim()).find((line) => line.startsWith("FINISH "));
  if (taskId && (answered !== undefined || finish)) {
    const reblock = answered?.startsWith("REBLOCK ") ? answered.slice("REBLOCK ".length) : undefined;
    const [, outcome = "done", ...rest] = reblock !== undefined ? ["FINISH", "blocked", reblock]
      : answered !== undefined ? ["FINISH", "done", `Carried on with ${answered}.`] : finish!.split(" ");
    const summary = rest.join(" ").replace(/\s*THEN-LIMITED$/, "");
    const outcomeText = await callTool(session, "finish_task", { taskId, outcome, summary }, true);
    log({ finished: { taskId, outcome, summary, outcomeText } });
    if (finish?.endsWith("THEN-LIMITED")) writeFileSync(join(HOME, `${profile}-limited`), "yes");
    await stream([`Finished the task: ${outcome}.`], 10);
    return done("end_turn");
  }
  const toolsLine = text.split("\n").map((line) => line.trim()).find((line) => line.startsWith("TOOLS "));
  if (toolsLine) {
    // One turn, several calls: what a turn that reads something and then writes does.
    const calls = JSON.parse(toolsLine.slice("TOOLS ".length)) as Array<[string, Record<string, unknown>]>;
    const outcomes: string[] = [];
    for (const [name, args] of calls) outcomes.push(`${name}: ${await callTool(session, name, args, true)}`);
    await stream([`Called ${outcomes.join("; ")}.`], 10);
    return done("end_turn");
  }
  if (text.startsWith("BROWSE ")) {
    // One browser step, reported as Perry's browser MCP tool call (artifacts/panel-auto-open), then quiet a while,
    // so the reply is still running when the dashboard reacts to it.
    const url = text.slice("BROWSE ".length).trim(), id = `browse-${Date.now()}`;
    await tool(id, { title: "assistant__browser", kind: "fetch", status: "pending", rawInput: { action: "open", url } });
    const outcome = await callTool(session, "browser", { action: "open", url }, true);
    await tool(id, { status: outcome.startsWith("ok") ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: outcome } }] }, false);
    await sleep(12_000);
    await stream([`Opened ${url}: ${outcome}.`], 10);
    return done("end_turn");
  }
  if (text.startsWith("TOOL ")) {
    // What the tool answered goes to the log, not the reply, so the chat's history does not repeat it.
    const [, name, ...rest] = text.split(" ");
    const outcome = await callTool(session, name, rest.length ? JSON.parse(rest.join(" ")) : {}, true);
    await stream([`Called ${name}: ${outcome}.`], 10);
    return done("end_turn");
  }
  if (text.startsWith("SAY ")) {
    // A reply given word for word, as a JSON string, so a test can show any Markdown.
    const words = (JSON.parse(text.slice("SAY ".length)) as string).split(/(?<=\n)/);
    await stream(words, 40);
    return done(signal.aborted ? "cancelled" : "end_turn");
  }
  if (text.startsWith("EDIT ")) {
    // One file written as an edit step, then a reply about it, word for word.
    const plan = JSON.parse(text.slice("EDIT ".length)) as { path: string; text: string; reply: string };
    const id = `edit-${Date.now().toString(36)}`;
    writeFileSync(plan.path, plan.text);
    await tool(id, { title: `Edit ${basename(plan.path)}`, kind: "edit", status: "in_progress", locations: [{ path: plan.path }], rawInput: { path: plan.path } });
    await tool(id, { status: "completed", content: [{ type: "diff", path: plan.path, oldText: "", newText: plan.text }] }, false);
    await sleep(500);
    await stream(plan.reply.split(/(?<=\n)/), 40);
    return done(signal.aborted ? "cancelled" : "end_turn");
  }
  if (text.startsWith("STEPS ")) {
    reply = await steps(session, text, update, say, signal);
    return done(signal.aborted ? "cancelled" : "end_turn");
  }
  if (text.startsWith("RUN ")) {
    const command = text.slice("RUN ".length);
    const id = `exec-${Date.now()}`;
    await tool(id, { title: "run_command", kind: "other", status: "pending", rawInput: { command } });
    await tool(id, { title: `Execute \`${command}\``, kind: "execute", status: "pending", rawInput: { variant: "Bash", command, description: "The owner asked for it" } }, false);
    let allowed = alwaysApprove || ["yolo", "full-access", "bypass"].includes(session.mode ?? "") || Boolean(session.autopilot);
    if (!allowed && profile === "pi") {
      // Pi has no approvals: Perry's extension asks (ctx.ui.confirm), which pi-acp turns into a yes-or-no request.
      if (!piExtension?.toolCall) throw new RequestError(-32603, "Perry's Pi extension was not loaded");
      const decided = await piExtension.toolCall({ type: "tool_call", toolName: "bash", toolCallId: id, input: { command } }, {
        hasUI: true,
        ui: {
          confirm: async (title: string, message: string) => {
            const asked = await client.request("session/request_permission", { sessionId: session.id, toolCall: { toolCallId: `ui-${id}`, title, status: "pending", rawInput: { message } }, options: permissionOptions("execute") });
            log({ permission: "pi-confirm", title, command, outcome: asked.outcome });
            return asked.outcome.outcome === "selected" && asked.outcome.optionId === "yes";
          },
        },
      });
      allowed = !decided?.block;
      if (!allowed && signal.aborted) { await tool(id, { status: "failed" }, false); return done("cancelled"); }
    } else if (!allowed) {
      const asked = await client.request("session/request_permission", {
        sessionId: session.id,
        toolCall: { toolCallId: id, title: `Execute \`${command}\``, kind: "execute", status: "pending", rawInput: { variant: "Bash", command, description: "The owner asked for it" } },
        options: permissionOptions("execute"),
      });
      log({ permission: "execute", command, outcome: asked.outcome, mode: session.mode, autopilot: session.autopilot });
      if (asked.outcome.outcome === "cancelled") { await tool(id, { status: "failed" }, false); return done("cancelled"); }
      allowed = allows(asked.outcome.optionId);
    }
    if (!allowed) {
      await tool(id, { status: "failed", content: [{ type: "content", content: { type: "text", text: "Rejected by the user." } }] }, false);
      await stream(["The command was declined, ", "so I did not run it."], 50);
      return done("end_turn");
    }
    await tool(id, { status: "completed", content: [{ type: "content", content: { type: "text", text: `(fake) ran: ${command}` } }] }, false);
    await stream([`I ran \`${command}\`. `, "It finished."], 50);
    return done("end_turn");
  }
  // An ordinary reply: a thought, a plan, then the answer in chunks.
  await update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "The owner wrote; answer briefly." } });
  await update({ sessionUpdate: "plan", entries: [{ content: "Answer the message", priority: "high", status: "in_progress" }] });
  const words = `Fake ${profile} reply to: ${text.slice(0, 120)}. One two three four five six seven eight nine ten.`.split(" ");
  const finished = await stream(words.map((word) => `${word} `), 120);
  await update({ sessionUpdate: "plan", entries: [{ content: "Answer the message", priority: "high", status: "completed" }] });
  return done(finished ? "end_turn" : "cancelled");
}

async function serve() {
  // Antigravity's server unpacks itself into its temp folder on every start (about 1 GB for real).
  if (profile === "antigravity") {
    const unpacked = join(process.env.TEMP ?? process.env.TMPDIR ?? tmpdir(), `_MEI${process.pid}`);
    mkdirSync(unpacked, { recursive: true });
    writeFileSync(join(unpacked, "server.bin"), "x".repeat(64 * 1024));
  }
  if (process.env.FAKE_ACP_START_DELAY_MS) await sleep(Number(process.env.FAKE_ACP_START_DELAY_MS));
  if (profile === "pi") piExtension = await loadPiExtension();
  log({ acp: argv, env: { MUSE_EXPERIMENTAL_ACP: process.env.MUSE_EXPERIMENTAL_ACP, DROID_DISABLE_AUTO_UPDATE: process.env.DROID_DISABLE_AUTO_UPDATE }, cwd: process.cwd() });
  const stream = ndJsonStream(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>);
  const loose = <T>(params: unknown) => params as T;
  /** The CLIs whose agent uses the CLI's own sign-in, with no authenticate call. */
  const CLI_SIGN_IN: Profile[] = ["fx", "kiro", "muse", "pi", "copilot", "kimi"];
  const needAuth = () => {
    if (CLI_SIGN_IN.includes(profile)) { if (!signedIn()) throw new RequestError(-32000, "Authentication required: log in before opening a session"); return; }
    if (profile === "devin") return;
    // Droid: a paired computer opens every session, as an API key does.
    if (profile === "droid" && signedIn()) return;
    if (!authenticated) throw new RequestError(-32000, "Authentication required");
  };
  const connection = agent({ name: `fake-${profile}` })
    .onRequest("initialize", loose, ({ params }) => {
      log({ method: "initialize", params });
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: profile !== "kiro",
          promptCapabilities: { embeddedContext: true, image: PROFILES.image },
          mcpCapabilities: { http: !["cursor", "kiro", "pi"].includes(profile), sse: !["cursor", "kiro", "pi"].includes(profile) },
          sessionCapabilities: PROFILES.resume ? { resume: {}, list: {}, close: {} } : {},
          ...(PROFILES.logout ? { auth: { logout: {} } } : {}),
        },
        authMethods: PROFILES.methods(),
        agentInfo: { name: PROFILES.name, version: profile === "antigravity" ? "1.2.1-fake" : "1.0.42-fake" },
        ...(profile === "fx" ? { _meta: { fx: { steering: true } } } : {}),
        ...(profile === "grok" ? { _meta: { defaultAuthMethodId: signedIn() ? "cached_token" : null } } : {}),
      };
    })
    .onRequest("authenticate", loose<{ methodId: string }>, async ({ params }) => {
      // Whether a key came, never the key.
      log({ method: "authenticate", methodId: params.methodId, geminiKeyPresent: Boolean(process.env.GEMINI_API_KEY), env: { GEMINI_HOME: process.env.GEMINI_HOME, TEMP: process.env.TEMP ?? process.env.TMPDIR } });
      if ((params.methodId === "cached_token" || params.methodId === "cursor_login") && signedIn()) { authenticated = true; return {}; }
      if (params.methodId === "factory-api-key") {
        if (process.env.FACTORY_API_KEY !== "fake-factory-key") throw new RequestError(-32602, "Invalid API key");
        authenticated = true;
        return {};
      }
      if (params.methodId === "gemini-api-key") {
        if (process.env.GEMINI_API_KEY !== GEMINI_KEY) throw new RequestError(-32602, "Invalid API key");
        authenticated = true;
        return {};
      }
      if (params.methodId === "oauth-personal") {
        if (!signedIn()) {
          // As Google's server does: the link on stdout, among the JSON-RPC lines.
          process.stdout.write("Open the following link to authenticate the ACP server: https://accounts.google.com/o/oauth2/v2/auth?fake=1&redirect_uri=http://127.0.0.1:1/\n");
          await sleep(Number(process.env.FAKE_ACP_LOGIN_MS) || 3000);
          writeFileSync(SIGNED_IN, "yes");
        }
        authenticated = true;
        return {};
      }
      throw new RequestError(-32000, `Authentication failed: ${params.methodId} is not available here`);
    })
    .onRequest("logout", loose, () => {
      log({ method: "logout" });
      rmSync(SIGNED_IN, { force: true });
      authenticated = false;
      return {};
    })
    .onRequest("session/new", loose<{ cwd: string; mcpServers: McpServer[]; _meta?: Record<string, unknown> }>, ({ params }) => {
      log({ method: "session/new", cwd: params.cwd, mcpServers: params.mcpServers, meta: params._meta });
      if (profile === "droid" && !authenticated) {
        // Factory's pairing: a session asked for before it is turned away with a code, until the owner confirms it.
        const pairing = join(HOME, "droid-pairing");
        if (!signedIn() && existsSync(pairing) && Date.now() - Number(readFileSync(pairing, "utf8")) > (Number(process.env.FAKE_ACP_LOGIN_MS) || 3000)) writeFileSync(SIGNED_IN, "yes");
        if (!signedIn()) {
          if (!existsSync(pairing)) writeFileSync(pairing, String(Date.now()));
          throw new RequestError(-32000, "This computer isn't paired with Factory yet. Visit https://app.factory.ai/cli/pair?fake=1 — Your code: DROI-1234");
        }
        rmSync(pairing, { force: true });
      } else needAuth();
      const session: Live = { id: `fake-${profile}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`, cwd: params.cwd, model: MODELS[profile][0], effort: "medium", messages: [], mcpServers: params.mcpServers, queue: Promise.resolve() };
      if (PROFILES.modes) session.mode = PROFILES.modes.currentModeId;
      sessions.set(session.id, session);
      save(session);
      return { sessionId: session.id, configOptions: config(session), ...(PROFILES.modes ? { modes: PROFILES.modes } : {}) };
    })
    .onRequest("session/resume", loose<{ sessionId: string; cwd: string; mcpServers?: McpServer[] }>, ({ params }) => {
      log({ method: "session/resume", sessionId: params.sessionId, mcpServers: params.mcpServers });
      needAuth();
      if (!PROFILES.resume) throw new RequestError(-32601, "Method not found");
      const session = restore(params.sessionId);
      if (!session) throw new RequestError(-32002, `Session not found: ${params.sessionId}`);
      if (params.mcpServers) session.mcpServers = params.mcpServers;
      // Antigravity comes back on its default model after a cold resume.
      if (profile === "antigravity") { session.model = MODELS.antigravity[0]; session.mode = "default"; }
      return { configOptions: config(session) };
    })
    .onRequest("session/load", loose<{ sessionId: string; cwd: string; mcpServers: McpServer[] }>, async ({ params, client }) => {
      log({ method: "session/load", sessionId: params.sessionId });
      needAuth();
      const session = restore(params.sessionId);
      if (!session) throw new RequestError(-32002, `Session not found: ${params.sessionId}`);
      session.mcpServers = params.mcpServers;
      for (const message of session.messages) {
        await client.notify("session/update", { sessionId: session.id, update: { sessionUpdate: message.role === "user" ? "user_message_chunk" : "agent_message_chunk", content: { type: "text", text: message.text } }, _meta: { isReplay: true } });
      }
      // As some agents do, a little of the replay arrives after the answer; the client must not take it for the next reply.
      setTimeout(() => void client.notify("session/update", { sessionId: session.id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "LATE-REPLAY " } } }), 100);
      return { configOptions: config(session) };
    })
    .onRequest("session/set_config_option", loose<{ sessionId: string; configId: string; value: string | boolean; type?: string }>, ({ params }) => {
      log({ method: "session/set_config_option", configId: params.configId, value: params.value, type: params.type });
      const session = restore(params.sessionId);
      if (!session) throw new RequestError(-32002, "Session not found");
      if (params.configId === "model") { session.model = String(params.value); session.modelSet = true; }
      else if (params.configId === effortId) session.effort = String(params.value);
      else if (params.configId === "mode" && (profile === "antigravity" || profile === "fx")) session.mode = String(params.value);
      else if (params.configId === "autopilot" && profile === "kiro") session.autopilot = params.value === true;
      else throw new RequestError(-32602, `unknown config option: ${params.configId}`);
      save(session);
      return { configOptions: config(session) };
    })
    .onRequest("session/set_mode", loose<{ sessionId: string; modeId: string }>, ({ params }) => {
      log({ method: "session/set_mode", modeId: params.modeId });
      const session = restore(params.sessionId);
      if (session) { session.mode = params.modeId; save(session); }
      return {};
    })
    .onRequest("session/prompt", loose<{ sessionId: string; prompt: ContentBlock[]; _meta?: { fx?: { steer?: boolean } } }>, async ({ params, client }) => {
      const session = restore(params.sessionId);
      if (!session) throw new RequestError(-32002, "Session not found");
      const texts = params.prompt.flatMap((block) => block.type === "text" ? [block.text] : []);
      if (profile === "devin" && !signedIn()) throw new RequestError(-32000, "Not logged in to Devin");
      if (profile === "fx" && params._meta?.fx?.steer && session.running) {
        // fx's steering: the message joins the running reply, and this prompt ends with it.
        log({ steer: "fx", text: texts.at(-1) });
        (session.steers ??= []).push(texts.at(-1)?.trim() ?? "");
        await session.queue;
        return { stopReason: "end_turn" as const };
      }
      if (texts.at(-1)?.trim().startsWith("REJECT")) {
        log({ rejected: texts.at(-1)?.trim(), context: texts.slice(0, -1).join("\n\n") || undefined });
        throw new RequestError(-32603, "Internal error: the prompt was turned away");
      }
      // Prompts to a busy session wait their turn, as Grok queues them.
      const queued = session.queue.then(async () => {
        const controller = new AbortController();
        session.running = controller;
        try { return await turn(client, session, params.prompt, controller.signal); }
        finally { if (session.running === controller) session.running = undefined; }
      });
      session.queue = queued.catch(() => {});
      const result = await queued;
      return { ...result, _meta: { inputTokens: 1200, outputTokens: 80, totalTokens: 1280, cachedReadTokens: 1000, reasoningTokens: 20 } };
    })
    .onRequest("_session/steer", loose<{ sessionId: string; message: string }>, ({ params }) => {
      // Kiro's steering: into the running reply.
      log({ steer: "kiro", text: params.message });
      const session = restore(params.sessionId);
      if (!session?.running) throw new RequestError(-32602, "No turn is running");
      (session.steers ??= []).push(params.message.trim());
      return {};
    })
    .onNotification("session/cancel", loose<{ sessionId: string }>, ({ params }) => {
      log({ method: "session/cancel", sessionId: params.sessionId, ignored: Boolean(process.env.FAKE_ACP_IGNORE_CANCEL) });
      // Antigravity may not implement cancel: FAKE_ACP_IGNORE_CANCEL plays that.
      if (!process.env.FAKE_ACP_IGNORE_CANCEL) sessions.get(params.sessionId)?.running?.abort();
    })
    .connect(stream);
  process.stdin.on("end", () => {
    log({ stdinClosed: true, ignored: Boolean(process.env.FAKE_ACP_IGNORE_STDIN) });
    // A server that does not end when its stdin closes: only ending its process tree stops it.
    if (process.env.FAKE_ACP_IGNORE_STDIN) setInterval(() => {}, 60_000);
    else setTimeout(() => process.exit(0), 50);
  });
  process.on("SIGTERM", () => { log({ sigterm: true }); process.exit(0); });
  await connection.closed;
}

if (!await cli()) {
  if (argv.includes("stdio") || argv.includes("acp") || argv.includes("--acp") || argv.includes("acp-daemon") || profile === "antigravity" || (profile === "pi" && !argv.length)) await serve();
  else { console.error(`fake-agent: unknown command ${argv.join(" ")}`); process.exit(2); }
}
