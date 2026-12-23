import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Every process whose command line or environment names `home` (a run's own throwaway Perry home), other than this
 * one: its server, its runner, `perry worker run`s still in flight and the supervisors they started, recorded or not,
 * and the workers whose command names a file there. A home from mkdtemp names nothing else on the machine.
 */
export function processesNaming(home: string): number[] {
  const found: number[] = [];
  if (process.platform === "linux") {
    for (const name of readdirSync("/proc")) {
      const pid = Number(name);
      if (!Number.isInteger(pid) || pid === process.pid) continue;
      try { if (readFileSync(`/proc/${pid}/environ`, "utf8").includes(home) || readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(home)) found.push(pid); } catch { /* gone, or not ours to read */ }
    }
    return found;
  }
  if (process.platform === "win32") return found;
  // macOS: -E adds the environment of this user's processes (not of platform binaries such as /bin/sh, whose command line still names it).
  const listed = spawnSync("ps", ["-A", "-E", "-ww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).stdout ?? "";
  for (const line of listed.split("\n")) {
    const match = /^\s*(\d+)\s(.*)$/.exec(line);
    if (match && Number(match[1]) !== process.pid && match[2].includes(home)) found.push(Number(match[1]));
  }
  return found;
}

/**
 * Stops them: SIGTERM first, so a supervisor stops its worker's whole process group, then again (a supervisor still
 * delivering exits on the second), then SIGKILL for anything left. Returns how many were found.
 */
export async function stopAll(home: string): Promise<number> {
  const first = processesNaming(home);
  for (const signal of ["SIGTERM", "SIGTERM", "SIGKILL"] as const) {
    const now = processesNaming(home);
    if (!now.length) break;
    for (const pid of now) try { process.kill(pid, signal); } catch { /* already gone */ }
    await sleep(1500);
  }
  return first.length;
}
