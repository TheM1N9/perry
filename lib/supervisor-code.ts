import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

/**
 * Which code `perry run` (the supervisor, scripts/perry.ts) runs: a hash of
 * scripts/perry.ts, every file of this checkout it imports, at any depth and
 * dynamic imports too, and the lockfile that pins its packages.
 *
 * The supervisor works it out as it starts and hands it to the dashboard it
 * runs (PERRY_SUPERVISOR_CODE). After an update it works it out again, and
 * when the update changed it, replaces itself with the new code
 * (scripts/perry.ts, replaceSupervisor). The dashboard, which every update
 * starts on the new code, works it out from the checkout and compares: a
 * supervisor that doesn't say, or says another, is older than the dashboard
 * (convex/updates.ts, supervisorState), and only restarting Perry brings it
 * up to date.
 */
export function supervisorCode(repo: string): string {
  const hash = createHash("sha256");
  for (const file of [...supervisorFiles(repo), join(repo, "pnpm-lock.yaml")].sort()) {
    hash.update(relative(repo, file).split(sep).join("/"));
    hash.update("\0");
    try { hash.update(readFileSync(/*turbopackIgnore: true*/ file)); } catch { hash.update("missing"); }
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/** `from "./x"`, `import "./x"`, `import("./x")` and `export … from "./x"`: the relative ones are this checkout's files. */
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+)["']/g;
const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs", ".cjs", "/index.ts", "/index.js"];

/** scripts/perry.ts and the files of this checkout it imports. */
export function supervisorFiles(repo: string): string[] {
  const seen = new Set<string>();
  const queue = [join(repo, "scripts", "perry.ts")];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    let text = "";
    try { text = readFileSync(/*turbopackIgnore: true*/ file, "utf8"); } catch { continue; /* gone: the hash says so */ }
    for (const [, specifier] of text.matchAll(IMPORT)) {
      const base = join(dirname(file), specifier);
      const found = EXTENSIONS.map((extension) => `${base}${extension}`).find((candidate) => isFile(candidate));
      if (found && !found.includes(`${sep}node_modules${sep}`)) queue.push(found);
    }
  }
  return [...seen];
}

function isFile(path: string): boolean {
  try { return existsSync(/*turbopackIgnore: true*/ path) && statSync(/*turbopackIgnore: true*/ path).isFile(); } catch { return false; }
}
