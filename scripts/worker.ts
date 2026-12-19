import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { asNode, HOME, perryFile } from "../runner/home";
import { MAX_WORKER_RESULT, WORKER_HEARTBEAT_MS, workerCompletion, workerDir, workerRegistration } from "../lib/worker-webhook";

const USAGE = "Use perry worker run --name <worker> --result <file> [--chat <id>] [--ask <text>] [--engine <name>] -- <command…>\n"
  + "  or perry worker run --completion <from register_worker> -- <command…>";

/**
 * `perry worker run … -- <command…>`: start a worker under Perry's supervision and return at once. A detached
 * supervisor (worker-supervisor.ts) starts the command, reports a heartbeat, and delivers the worker's end to the chat
 * that started it on any exit, with its result file or the end of its output. Prints the event id and where its output goes.
 */
/** Whether this runs inside a systemd service's control group (Perry's own, on Linux). */
function underService(): boolean {
  if (process.platform !== "linux") return false;
  try { return /\.service$/m.test(readFileSync("/proc/self/cgroup", "utf8").trim()); } catch { return false; }
}

/** The process started and still running a moment later; null if it could not start, or ended at once with an error. */
async function start([program, ...args]: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(program, args, { detached: true, stdio: "ignore", windowsHide: true, cwd: process.cwd(), env });
  const started = await new Promise<boolean>((done) => {
    child.once("error", () => done(false));
    // systemd-run with no user manager to talk to fails at once, non-zero; the supervisor itself only ever exits 0.
    child.once("exit", (code) => done(code === 0));
    child.once("spawn", () => setTimeout(() => done(true), 300));
  });
  child.unref();
  return started ? child : null;
}

export async function run(args: string[], env: Record<string, string>): Promise<boolean> {
  const split = args.indexOf("--");
  const command = split < 0 ? [] : args.slice(split + 1);
  if (split < 0 || !command.length) { console.error(USAGE); return false; }
  try {
    const { values } = parseArgs({ args: args.slice(0, split), strict: true, options: {
      name: { type: "string" }, result: { type: "string" }, ask: { type: "string" }, chat: { type: "string" },
      engine: { type: "string" }, port: { type: "string" }, completion: { type: "string" },
    } });
    const port = Number(values.port ?? process.env.PERRY_PORT ?? env.PERRY_PORT ?? 7377);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
    let worker: { name: string; result: string; ask?: string; eventId: string; token: string; expiresAt: number };
    if (values.completion) {
      if (values.name || values.result || values.ask || values.chat || values.engine) throw new Error("--completion carries the worker's name, result and question");
      const completion = workerCompletion.parse(JSON.parse(Buffer.from(values.completion, "base64url").toString("utf8")));
      // The token is checked by Perry; its expiry is Perry's to say, so the supervisor tries for the registration's seven days.
      worker = { name: completion.name, result: completion.result, ...(completion.ask ? { ask: completion.ask } : {}),
        eventId: completion.event, token: completion.token, expiresAt: Date.now() + 7 * 24 * 60 * 60_000 };
    } else {
      const input = workerRegistration.parse({ name: values.name, result: values.result ? resolve(values.result) : undefined,
        ...(values.ask ? { ask: values.ask } : {}), ...(values.chat ? { chat: values.chat } : {}), engine: values.engine ?? command[0].split(/[\\/]/).pop()!.slice(0, 40) });
      const key = process.env.DASHBOARD_KEY ?? env.DASHBOARD_KEY;
      if (!key) throw new Error("No dashboard key: run this on Perry's computer, or use --completion from register_worker");
      const response = await fetch(`http://127.0.0.1:${port}/api/workers/register`, { method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: { "content-type": "application/json", "x-perry-key": key }, body: JSON.stringify(input) });
      if (!response.ok) throw new Error(`Perry refused the worker (HTTP ${response.status})`);
      const registered = await response.json() as { eventId: string; token: string; expiresAt: number };
      worker = { name: input.name, result: input.result, ...(input.ask ? { ask: input.ask } : {}), ...registered };
    }
    const dir = workerDir(HOME, worker.eventId);
    const config = { ...worker, port, command, cwd: process.cwd(), dir, heartbeatMs: WORKER_HEARTBEAT_MS, maxResult: MAX_WORKER_RESULT };
    const childEnv = { ...process.env, ...asNode(), PERRY_WORKER: Buffer.from(JSON.stringify(config)).toString("base64url") };
    const argv = [process.execPath, perryFile("scripts", "worker-supervisor")];
    // Started from Perry's own service (an engine's shell), it would be in that service's control group, which systemd
    // stops whole: a Perry restart or update would end every worker. A scope of its own keeps it out (systemd-run execs
    // the supervisor in place, so its pid is the supervisor's). launchd stops only the service's process group, which
    // `detached` already leaves.
    const scoped = underService() ? await start(["systemd-run", "--user", "--scope", "--quiet", "--collect", `--unit=perry-worker-${worker.eventId.slice(0, 8)}-${Date.now()}`, "--", ...argv], childEnv) : null;
    const supervisor = scoped ?? await start(argv, childEnv);
    if (!supervisor) throw new Error("Could not start the supervisor");
    console.log(JSON.stringify({ eventId: worker.eventId, supervisor: supervisor.pid, output: join(dir, "log") }, null, 2));
    return true;
  } catch (error) {
    // The token can be in the arguments: keep it out of the engine's output.
    console.error(`Worker not started: ${error instanceof Error && !/[a-f0-9]{64}/.test(error.message) ? error.message : "check the arguments"}. ${USAGE}`);
    return false;
  }
}
