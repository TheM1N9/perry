/**
 * The supervisor `perry worker run` leaves behind (scripts/worker.ts): it starts the worker, tells Perry it runs
 * (a heartbeat of about 120 bytes a minute), and when the worker exits, however it exits, delivers how it ended itself.
 * It waits on the child's exit event (the kernel's SIGCHLD through libuv), so it costs nothing while the worker works.
 *
 * Kept to Node built-ins, with no Perry module loaded: one of these lives as long as its worker.
 */
import { spawn } from "node:child_process";
import { closeSync, fstatSync, mkdirSync, openSync, readSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";

type Config = {
  name: string; result: string; ask?: string; eventId: string; token: string; port: number;
  command: string[]; cwd: string; dir: string; expiresAt: number; heartbeatMs: number; maxResult: number;
};

const config = JSON.parse(Buffer.from(process.env.PERRY_WORKER ?? "", "base64url").toString("utf8")) as Config;
// The token stays with the supervisor: the worker's own environment never has it.
delete process.env.PERRY_WORKER;
// Set only so this supervisor runs as Node under the desktop app's Electron: an Electron app the worker starts must not.
delete process.env.ELECTRON_RUN_AS_NODE;
const base = `http://127.0.0.1:${config.port}/api/workers`;
const headers = { "content-type": "application/json", authorization: `Bearer ${config.token}` };
const startedAt = Date.now();
mkdirSync(config.dir, { recursive: true });
const logPath = join(config.dir, "log");
const log = openSync(logPath, "a");

// On Windows an engine is a .cmd shim, which starts only through cmd.exe (as runner/engines/process.ts starts engines).
const windows = process.platform === "win32";
const cmdArg = (arg: string) => /[\s"&|<>^()%!]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
const child = spawn(windows ? process.env.COMSPEC || "cmd.exe" : config.command[0],
  windows ? ["/d", "/s", "/c", `"${config.command.map(cmdArg).join(" ")}"`] : config.command.slice(1), {
    cwd: config.cwd, env: process.env, stdio: ["ignore", log, log], detached: !windows, windowsHide: true, windowsVerbatimArguments: windows,
  });
closeSync(log);
// Started: the one line `perry worker run` waits for (SUPERVISOR_STARTED; this file loads no Perry module). Nothing is
// written to stdout after it, so a pipe closed since is never written to.
try { writeSync(1, "perry-worker-started\n"); } catch { /* started some other way, with no one waiting */ }

let stopping = false;
let finished = false;
const beat = () => void fetch(`${base}/beat`, {
  method: "POST", headers, signal: AbortSignal.timeout(10_000), redirect: "error",
  body: JSON.stringify({ eventId: config.eventId, pid: process.pid, ...(child.pid ? { childPid: child.pid } : {}), host: hostname(), startedAt, engine: basename(config.command[0]).replace(/\.(exe|cmd|bat)$/i, "").slice(0, 40) || undefined }),
}).then((response) => response.body?.cancel()).catch(() => {});
const heartbeat = setInterval(beat, config.heartbeatMs);
beat();

// Stopped (perry stop, a shutdown, the owner): the worker's whole process group goes too, and it is reported stopped.
// Already ended and only delivering: exit.json is saved, and Perry's sweep delivers it once this is gone.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => {
  if (finished) process.exit(0);
  stopping = true;
  if (!child.pid) return;
  // Its whole tree: a process group here, cmd.exe and what it started on Windows.
  if (windows) spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => {});
  else try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ }
});

child.on("error", (error) => void finish({ outcome: "failed" }, `Could not start ${JSON.stringify(config.command[0])}: ${error.message}`));
child.on("exit", (code, signal) => void finish({
  outcome: stopping ? "stopped" : signal || code !== 0 ? "failed" : "done",
  ...(code !== null && code >= -1024 && code <= 1024 ? { exitCode: code } : {}),
  ...(signal ? { signal } : {}),
}, code !== null && (code < -1024 || code > 1024) ? `Exit code ${code}.` : undefined));

type Exit = { outcome: "done" | "failed" | "stopped"; exitCode?: number; signal?: string };

async function finish(exit: Exit, note?: string) {
  if (finished) return;
  finished = true;
  clearInterval(heartbeat);
  const finishedAt = Date.now();
  // Saved before delivery: if this process dies before Perry has it, Perry's sweep delivers it from here.
  const record = join(config.dir, "exit.json");
  writeFileSync(`${record}.tmp`, JSON.stringify({ ...exit, finishedAt }));
  renameSync(`${record}.tmp`, record);
  const result = read(config.result, config.maxResult - 256, "head");
  const output = result === undefined ? read(logPath, 16 * 1024, "tail") : undefined;
  const text = [note, result ?? `(No result file at ${config.result}. The end of its output:)\n${output ?? "(none)"}`].filter(Boolean).join("\n\n");
  let report: Record<string, unknown> = { name: config.name, result: config.result, ...(config.ask ? { ask: config.ask } : {}),
    eventId: config.eventId, text: clip(text, config.maxResult), ...exit, finishedAt };
  // Until Perry has it: through a restart of Perry, or a computer that slept. Refused for good: nothing more to do.
  for (let attempt = 0; Date.now() < config.expiresAt; attempt++) {
    try {
      const response = await fetch(`${base}/notify`, { method: "POST", headers, body: JSON.stringify(report), signal: AbortSignal.timeout(15_000), redirect: "error" });
      await response.body?.cancel();
      if (response.ok || [401, 403, 409, 413].includes(response.status)) break;
      // An older Perry (a downgrade while it ran) refuses fields it does not know: once more with the first version's.
      if (response.status === 400) {
        if (!("finishedAt" in report)) break;
        const { finishedAt: _at, ...older } = report;
        report = older;
        continue;
      }
    } catch { /* Perry is not up: try again */ }
    await new Promise((done) => setTimeout(done, Math.min(30_000, 500 * 2 ** attempt)));
  }
  process.exit(0);
}

/** Up to `max` bytes of a regular file: its start (a result), or its end (output). */
function read(path: string, max: number, from: "head" | "tail"): string | undefined {
  try {
    const fd = openSync(path, "r");
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) return undefined;
      const buffer = Buffer.alloc(Math.min(stat.size, max));
      readSync(fd, buffer, 0, buffer.length, from === "tail" ? stat.size - buffer.length : 0);
      const text = buffer.toString("utf8");
      return from === "head" && stat.size > max ? `${text}\n\n(Cut at ${max} bytes of ${stat.size}.)` : text;
    } finally { closeSync(fd); }
  } catch { return undefined; }
}

/** The text within the server's limit, in bytes. */
function clip(text: string, max: number): string {
  const bytes = Buffer.from(text, "utf8");
  return bytes.length <= max ? text : bytes.subarray(0, max - 64).toString("utf8").replace(/�$/, "") + "\n(cut)";
}

