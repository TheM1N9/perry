#!/usr/bin/env node
/**
 * A stand-in `claude` (Claude Code's CLI) for Perry's end-to-end runs, as far as Perry and the Claude Agent SDK
 * use it: `--version`, `auth status --json`, and the stream-json session the SDK drives (control requests answered,
 * system init once, each user message answered with one assistant message and a result). Nothing is sent anywhere.
 *
 * Sessions are files under FAKE_CLAUDE_HOME/sessions, as Claude Code keeps them on the computer that ran them:
 * `--session-id <id>` makes one, `--resume <id>` needs one, and without it answers as Claude Code does
 * ("No conversation found with session ID: <id>", startup_failure_reason resume_target_not_found) and exits.
 * FAKE_CLAUDE_HOME/usage.json, when present, is the plan's limits get_usage reports: { "five_hour": 12,
 * "seven_day": 95, "resetsInHours": 72 }. FAKE_CLAUDE_HOME/log.jsonl records every start and message.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";

const HOME = process.env.FAKE_CLAUDE_HOME;
if (!HOME) { process.stderr.write("FAKE_CLAUDE_HOME is not set\n"); process.exit(2); }
mkdirSync(join(HOME, "sessions"), { recursive: true });
const args = process.argv.slice(2);
const log = (entry) => appendFileSync(join(HOME, "log.jsonl"), `${JSON.stringify({ at: Date.now(), pid: process.pid, ...entry })}\n`);
const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
/** A flag's value, given as `--name value` or `--name=value` (the SDK passes the session ones the second way). */
const flag = (name) => {
  const joined = args.find((arg) => arg.startsWith(`${name}=`));
  if (joined) return joined.slice(name.length + 1);
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

if (args[0] === "--version") { console.log("2.1.999 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }));
  process.exit(0);
}

const resume = flag("--resume");
const sessionId = resume ?? flag("--session-id") ?? randomUUID();
const file = join(HOME, "sessions", `${sessionId}.json`);
log({ start: { resume: resume ?? null, sessionId: flag("--session-id") ?? null, model: flag("--model") ?? null } });
if (resume && !existsSync(file)) {
  // What Claude Code itself does for a session it does not have (checked against claude 2.1 with --resume of a made-up id).
  log({ missing: resume });
  process.stderr.write(`No conversation found with session ID: ${resume}\n`);
  out({
    type: "result", subtype: "error_during_execution", duration_ms: 0, duration_api_ms: 0, is_error: true, num_turns: 0, stop_reason: null,
    session_id: resume, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    modelUsage: {}, permission_denials: [], uuid: randomUUID(), errors: [`No conversation found with session ID: ${resume}`], startup_failure_reason: "resume_target_not_found",
  });
  process.exit(1);
}
const session = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { id: sessionId, messages: [] };
const save = () => writeFileSync(file, JSON.stringify(session));
save();

const MODELS = [{ value: "default", displayName: "Default (fake)", description: "The fake's default model" }, { value: "claude-fake-haiku", displayName: "Fake Haiku", description: "The fake's fast model" }];
const usage = () => {
  const path = join(HOME, "usage.json");
  if (!existsSync(path)) return { rate_limits_available: false };
  const said = JSON.parse(readFileSync(path, "utf8"));
  const resets = new Date(Date.now() + (said.resetsInHours ?? 72) * 3_600_000).toISOString();
  return { rate_limits_available: true, subscription_type: "max", rate_limits: { five_hour: { utilization: said.five_hour ?? 0, resets_at: new Date(Date.now() + 3_600_000).toISOString() }, seven_day: { utilization: said.seven_day ?? 0, resets_at: resets } } };
};
const answer = (request) => {
  switch (request.subtype) {
    case "initialize": return { commands: [], agents: [], models: MODELS, account: { subscriptionType: "max" }, output_style: "default", available_output_styles: ["default"] };
    case "get_usage": return usage();
    default: return {};
  }
};
const tokens = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };

let initialized = false;
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.type === "control_request") {
    log({ control: message.request?.subtype });
    out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: answer(message.request ?? {}) } });
    return;
  }
  if (message.type !== "user") return;
  const content = message.message?.content;
  const text = typeof content === "string" ? content : (content ?? []).filter((block) => block.type === "text").map((block) => block.text).join("\n");
  const history = /Earlier chat history \(context, not a new user request\)/.test(text);
  session.messages.push(text.slice(0, 4000));
  save();
  log({ message: { session: sessionId, resumed: Boolean(resume), history, about: /^# About the owner/m.test(text), project: /^# This project: /m.test(text), chars: text.length, seen: session.messages.length } });
  if (!initialized) {
    initialized = true;
    out({ type: "system", subtype: "init", session_id: sessionId, cwd: process.cwd(), tools: [], mcp_servers: [], model: flag("--model") ?? "default", permissionMode: "default", apiKeySource: "none", slash_commands: [], output_style: "default", uuid: randomUUID() });
  }
  // Words, never a job's NOTHING: a reply is kept in the chat, so a later session has a chat so far to be seeded with.
  const reply = `Fake Claude answered in session ${sessionId}${history ? " with the chat so far" : ""}.`;
  out({ type: "assistant", message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: "claude-fake", content: [{ type: "text", text: reply }], stop_reason: "end_turn", stop_sequence: null, usage: tokens }, parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID() });
  out({
    type: "result", subtype: "success", is_error: false, duration_ms: 5, duration_api_ms: 5, num_turns: 1, result: reply, stop_reason: "end_turn",
    session_id: sessionId, total_cost_usd: 0, usage: tokens, modelUsage: {}, permission_denials: [], uuid: randomUUID(),
    ...(message.uuid ? { user_message_uuid: message.uuid } : {}),
  });
});
lines.on("close", () => process.exit(0));
