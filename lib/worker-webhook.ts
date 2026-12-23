import { z } from "zod";
import { join } from "node:path";

export const MAX_WORKER_RESULT = 128 * 1024;
export const DEFAULT_WORKER_ASK = "Report what was done, what was verified, and anything still open.";
export const WORKER_COMMAND_TOO_LONG = "Worker completion command is too long. Shorten the name, result path or reporting question.";
export const workerRegistration = z.object({
  name: z.string().trim().min(1).max(200),
  result: z.string().min(1).max(4096),
  ask: z.string().trim().min(1).max(2000).optional(),
  chat: z.string().min(1).max(100).optional(),
  /** The engine or program doing the work (claude, codex, …), for the chat's Agents panel. */
  engine: z.string().trim().min(1).max(40).optional(),
}).strict();
/** How a worker ended: done (exit 0), failed (non-zero exit, signal, or could not start), lost (the sweeper), stopped. */
export const WORKER_OUTCOMES = ["done", "failed", "lost", "stopped"] as const;
export type WorkerOutcome = (typeof WORKER_OUTCOMES)[number];
export const workerEvent = workerRegistration.omit({ engine: true }).extend({
  eventId: z.string().min(1).max(200),
  text: z.string().max(MAX_WORKER_RESULT),
  /** Set by the supervisor (`perry worker run`) from how the process ended; unset, the worker's own report. */
  outcome: z.enum(WORKER_OUTCOMES).optional(),
  exitCode: z.number().int().min(-1024).max(1024).optional(),
  signal: z.string().regex(/^[A-Z0-9]{2,16}$/).optional(),
  /** When the process exited, by the supervisor's clock (it can be delivered much later: Perry was down). */
  finishedAt: z.number().int().positive().optional(),
}).strict();
/** The supervisor's liveness report: at start, then every WORKER_HEARTBEAT_MS. About 120 bytes. */
export const workerBeat = z.object({
  eventId: z.string().min(1).max(200),
  pid: z.number().int().positive(),
  childPid: z.number().int().positive().optional(),
  host: z.string().trim().min(1).max(255),
  startedAt: z.number().int().positive(),
  /** The program it runs, when its registration did not name the engine. */
  engine: z.string().trim().min(1).max(40).optional(),
}).strict();
export const workerCompletion = workerRegistration.omit({ chat: true, engine: true }).extend({
  event: z.string().min(1).max(200), token: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

/**
 * Supervision timings, from the owner's history (artifacts/children-lifecycle/study.txt): workers ran 14.9 min at p50,
 * 8.3 h at p99 and 14.5 h at most, so no limit on how long one runs is safe. A worker is lost only when its heartbeat
 * lapsed AND its supervisor's pid is gone (or, on another computer, its heartbeat has not synced for a long time). A
 * sleeping computer stops Perry and the supervisor together, so a stale heartbeat alone (sleep, a Perry restart) is
 * never death.
 */
export const WORKER_HEARTBEAT_MS = 60_000;
/** Two and a half heartbeats: a dead supervisor is found within 3.5 min, under the parent's 7.5 min p99 queue wait. */
export const WORKER_STALE_MS = 150_000;
/** Another computer's worker is seen only through sync, with no pid to check here: half an hour of silence. */
export const WORKER_REMOTE_STALE_MS = 30 * 60_000;
/**
 * A completion not admitted to its parent chat (paused, queue full) is retried; past this it is also listed in Needs
 * you. The parent's follow-up turn started at most 7.5 min after a worker's event (p99 and max) and 11.1 min after a
 * task's handoff, so 15 min is past every delay seen.
 */
export const WORKER_ESCALATE_MS = 15 * 60_000;
/** What a supervisor writes on its stdout once it has started its worker (scripts/worker-supervisor.ts), the one line `perry worker run` waits for. */
export const SUPERVISOR_STARTED = "perry-worker-started";
/** Where `perry worker run` keeps a worker's output and exit record: under Perry's home, never a path a client names. */
export const workerDir = (home: string, eventId: string) => join(home, "workers", eventId.replace(/[^A-Za-z0-9_-]/g, "_"));

/** The supervised launch: `perry worker run` with the same scoped credentials; the worker's own command goes after `--`. */
export function workerRunCommand(input: { name: string; result: string; eventId: string; token: string; ask?: string; port?: number }): string {
  return workerCommand(input).replace(/^perry notify /, "perry worker run ") + " --";
}

/** Base64url survives both shell parsing and Windows' perry.cmd second parse. It is not encryption. */
export function workerCommand(input: { name: string; result: string; eventId: string; token: string; ask?: string; port?: number }): string {
  const completion = workerCompletion.parse({ name: input.name, result: input.result, event: input.eventId,
    token: input.token, ...(input.ask ? { ask: input.ask } : {}) });
  const command = `perry notify --completion ${Buffer.from(JSON.stringify(completion)).toString("base64url")} --port ${input.port ?? 7377}`;
  if (command.length > 7000) throw new Error(WORKER_COMMAND_TOO_LONG);
  return command;
}
