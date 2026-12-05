import type { Engine, EngineKind } from "../engine";
import { ClaudeEngine } from "./claude";
import { CodexEngine } from "./codex";
import { AntigravityEngine } from "./antigravity";
import { OpenCodeEngine } from "./opencode";
import { GrokEngine } from "./grok";
import { CursorEngine } from "./cursor";
import { FxEngine } from "./fx";
import { KiroEngine } from "./kiro";
import { MuseEngine } from "./muse";
import { PiEngine } from "./pi";
import { CopilotEngine } from "./copilot";
import { DroidEngine } from "./droid";
import { KimiEngine } from "./kimi";
import { DevinEngine } from "./devin";
import { GeminiEngine } from "./gemini";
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
    // T3 Code's other providers, each through its CLI's ACP server (cli-acp.ts).
    new CursorEngine(options.warn),
    new FxEngine(options.warn),
    new KiroEngine(options.warn),
    new MuseEngine(options.warn),
    new PiEngine(options.warn),
    new CopilotEngine(options.warn),
    new DroidEngine(options.warn),
    new KimiEngine(options.warn),
    new DevinEngine(options.warn),
    new GeminiEngine(options.warn, options.secret),
  ];
  return new Map(engines.map((engine) => [engine.kind, engine]));
}
