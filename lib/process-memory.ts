import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * How much memory a process holds, for perry doctor (issue #401). Resident is
 * all of it in RAM; anonymous is the part no file backs (heaps, native
 * buffers, a loaded model), which Linux reports and which is what the process
 * itself is keeping. Bytes. Elsewhere than Linux and macOS: nothing.
 */
export type ProcessMemory = { pid: number; command: string; rss: number; anon?: number };

/** RssAnon from /proc on Linux, in bytes; undefined elsewhere or for a process gone. */
export function anonymousBytes(pid: number): number | undefined {
  if (process.platform !== "linux") return undefined;
  try {
    const kb = readFileSync(`/proc/${pid}/status`, "utf8").match(/^RssAnon:\s+(\d+)/m)?.[1];
    return kb ? Number(kb) * 1024 : undefined;
  } catch {
    return undefined;
  }
}

/** A process and the ones it started, each with its memory; empty where ps is not there to ask (Windows). */
export function processTree(root: number): ProcessMemory[] {
  if (process.platform === "win32") return [];
  const listed = spawnSync("ps", ["-A", "-o", "pid=,ppid=,rss=,args="], { encoding: "utf8" });
  if (listed.status !== 0) return [];
  const rows = listed.stdout.split("\n").map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)).filter((row) => row !== null)
    .map((row) => ({ pid: Number(row[1]), ppid: Number(row[2]), rss: Number(row[3]) * 1024, command: row[4] }));
  const tree: ProcessMemory[] = [];
  const wanted = new Set([root]);
  // Parents are listed before their children only by chance, so the tree is grown until it stops growing.
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows) {
      if ((row.pid === root || wanted.has(row.ppid)) && !tree.some((known) => known.pid === row.pid)) {
        wanted.add(row.pid);
        tree.push({ pid: row.pid, command: row.command, rss: row.rss, anon: anonymousBytes(row.pid) });
        grew = true;
      }
    }
  }
  return tree;
}

export const megabytes = (bytes: number) => `${Math.round(bytes / 2 ** 20)} MB`;
