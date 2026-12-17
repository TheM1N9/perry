import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * CLIProxyAPI (`cliproxyapi`) on this computer: a local server that speaks
 * Anthropic's API and spreads requests over the Claude accounts signed in to
 * it. When its config has a client key and its server answers with it, every
 * `claude` Perry starts talks to Anthropic through it (ANTHROPIC_BASE_URL and
 * ANTHROPIC_AUTH_TOKEN); otherwise Claude Code uses its own sign-in, as before.
 * PERRY_CLAUDE_PROXY=off turns it off; PERRY_CLIPROXY_CONFIG names its config.
 */

const CONFIGS = [
  "/opt/homebrew/etc/cliproxyapi.conf",
  "/usr/local/etc/cliproxyapi.conf",
  join(homedir(), ".cli-proxy-api", "config.yaml"),
];
/** How long a probe's answer holds. */
const FRESH_MS = 30_000;
const PROBE_TIMEOUT_MS = 1_500;

type Route = { url: string; key: string };

const unquote = (value: string) => value.replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2");

/** server.host, server.port, server.tls.enable and the first of access.api-keys, from its YAML. */
export function parseConfig(text: string): Route | null {
  let section = "";
  let sub = "";
  let host = "127.0.0.1";
  let port = 0;
  let tls = false;
  let key = "";
  let inKeys = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    const item = line.trim().match(/^-\s*(.+)$/);
    if (item) {
      if (inKeys && !key) key = unquote(item[1]);
      continue;
    }
    const pair = line.trim().match(/^([\w-]+):\s*(.*)$/);
    if (!pair) continue;
    const [, name, value] = pair;
    if (indent === 0) { section = name; sub = ""; inKeys = false; continue; }
    if (indent <= 2) sub = name;
    inKeys = section === "access" && name === "api-keys";
    if (section !== "server") continue;
    if (indent <= 2 && name === "host" && unquote(value)) host = unquote(value);
    if (indent <= 2 && name === "port") port = Number(unquote(value)) || 0;
    if (sub === "tls" && name === "enable") tls = unquote(value) === "true";
  }
  if (!port || !key) return null;
  const reach = host === "0.0.0.0" || host === "::" || host === "" ? "127.0.0.1" : host.includes(":") ? `[${host}]` : host;
  return { url: `${tls ? "https" : "http"}://${reach}:${port}`, key };
}

let cached: { route: Route | null; at: number } | null = null;
let probing: Promise<void> | null = null;

function configPath(): string | undefined {
  const named = process.env.PERRY_CLIPROXY_CONFIG?.trim();
  if (named) return named;
  return CONFIGS.find((path) => existsSync(path));
}

async function probe(): Promise<void> {
  const config = configPath();
  let route: Route | null = null;
  if (config && process.env.PERRY_CLAUDE_PROXY !== "off") {
    try {
      const found = parseConfig(readFileSync(config, "utf8"));
      // Up, and taking this key: anything else and Claude Code keeps its own sign-in.
      if (found) {
        const answer = await fetch(`${found.url}/v1/models`, { headers: { "x-api-key": found.key }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
        if (answer.ok) route = found;
      }
    } catch { /* not running, or no config: direct */ }
  }
  cached = { route, at: Date.now() };
}

/** Looks again when the last look is stale; the next claudeProxyEnv() reads what it found. */
export async function refreshClaudeProxy(): Promise<void> {
  if (cached && Date.now() - cached.at < FRESH_MS) return;
  probing ??= probe().finally(() => { probing = null; });
  await probing;
}

/** What a `claude` should be started with to go through the proxy, or nothing to go direct. */
export function claudeProxyEnv(): Record<string, string> | null {
  const route = cached?.route;
  if (!route || process.env.PERRY_CLAUDE_PROXY === "off") return null;
  return { ANTHROPIC_BASE_URL: route.url, ANTHROPIC_AUTH_TOKEN: route.key };
}
