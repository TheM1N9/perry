import type { Engine, EngineKind } from "../engine";
import { ClaudeEngine } from "./claude";
import { CodexEngine } from "./codex";
import { AntigravityEngine } from "./antigravity";
import { OpenCodeEngine } from "./opencode";
import { GrokEngine } from "./grok";
import { addEngineBins } from "../versions";

/**
 * The engines this runner can drive. Each is made once and starts its CLI
 * only when first used. An engine PR adds its line here.
 */
export function createEngines(options: { warn: (line: string) => void; secret?: (name: string) => Promise<string | undefined> }): Map<EngineKind, Engine> {
  // The CLIs Perry installed himself from Settings are found like any other (versions.ts, installPlan).
  addEngineBins();
  const engines: Engine[] = [
    new CodexEngine(options.warn),
    new GrokEngine(options.warn),
    new ClaudeEngine(options.warn),
    new AntigravityEngine(options.warn, options.secret),
    new OpenCodeEngine(options.warn),
  ];
  return new Map(engines.map((engine) => [engine.kind, engine]));
}
