#!/usr/bin/env bun
/**
 * `bun scripts/lint.ts` — the few code rules CI holds the checked-in source to, read with the TypeScript parser
 * Perry already installs (issue #406). Tests (`*.test.*`), `artifacts/` and generated code are left out.
 *
 *   - An empty `catch {}` hides the failure it swallows. Each one either handles the error or says, in a comment
 *     inside the braces, why ignoring it is safe: `catch { /* the stream is already closed *\/ }`.
 *   - `any`, `@ts-ignore` and `@ts-expect-error` are not allowed in the files listed in STRICT.
 *   - Everywhere else the number of `any`s may only go down: ANY_BASELINE is the most there may be. When the count
 *     drops, lower ANY_BASELINE to it in the same change so it cannot creep back up.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const STRICT = new Set(["convex/lib/browser.ts", "server/whatsapp.ts", "runner/codex.ts"]);
const ANY_BASELINE = 12;

const files = execFileSync("git", ["ls-files", "-z", "--", "*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.mjs", "*.cjs"], { encoding: "utf8" })
  .split("\0")
  .filter(file => file && !file.startsWith("artifacts/") && !file.includes("/_generated/") && !/\.test\.[cm]?[jt]sx?$/.test(file) && !file.endsWith(".d.ts"));

const problems: string[] = [];
let anys = 0;

for (const file of files) {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : file.endsWith("ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const where = (node: ts.Node) => `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const visit = (node: ts.Node) => {
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      // The text between the braces: whitespace alone means nobody said why the error does not matter.
      const inside = text.slice(node.block.getStart(source) + 1, node.block.end - 1);
      if (!/\/[/*]/.test(inside)) problems.push(`${where(node)}  empty catch: handle the error, or say in a comment inside the braces why ignoring it is safe`);
    }
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      if (STRICT.has(file)) problems.push(`${where(node)}  \`any\` in a file that must have none: use a real type, or unknown and narrow it`);
      else anys++;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (STRICT.has(file)) {
    for (const match of text.matchAll(/(?:\/\/|\/\*)\s*@ts-(?:ignore|expect-error)\b/g)) {
      problems.push(`${file}:${text.slice(0, match.index).split("\n").length}  @ts-ignore/@ts-expect-error in a file that must have none`);
    }
  }
}

if (anys > ANY_BASELINE) problems.push(`${anys} \`any\`s outside the strict files, more than ANY_BASELINE (${ANY_BASELINE}) in scripts/lint.ts: type the new ones`);

for (const problem of problems) console.error(problem);
if (problems.length) process.exit(1);
console.log(`lint: ${files.length} files clean (${anys} \`any\`s outside the strict files, baseline ${ANY_BASELINE})`);
if (anys < ANY_BASELINE) console.log(`lint: lower ANY_BASELINE in scripts/lint.ts to ${anys}`);
