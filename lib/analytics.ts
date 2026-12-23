import type { PostHog } from "posthog-js";

const CONSENT_KEY = "perry.analytics.consent";
/** On in a production build unless this browser or the installation turned it off (Settings > Privacy). */
export function dashboardAnalyticsAllowed(requireExplicit = false): boolean {
  if (typeof window === "undefined" || process.env.NEXT_PUBLIC_POSTHOG_ENABLED === "false") return false;
  try {
    const saved = localStorage.getItem(CONSENT_KEY);
    if (saved !== null || requireExplicit) return saved === "true";
    return process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_POSTHOG_ENABLED === "true";
  } catch { return false; }
}
export function setDashboardAnalyticsConsent(enabled: boolean) {
  localStorage.setItem(CONSENT_KEY, String(enabled));
  if (!enabled) {
    client?.opt_out_capturing();
    if (waiting) waiting = [];
  }
}

type Properties = Record<string, string | number | boolean>;
/**
 * PostHog is downloaded only when diagnostics are on (instrumentation-client.ts).
 * While it loads, the first events wait here, a bounded few; once it has
 * loaded, or failed to, they are sent or dropped and nothing waits again.
 */
let client: PostHog | undefined;
let waiting: [string, Properties][] | undefined;
const MAX_WAITING = 50;

export function startDashboardAnalytics(load: Promise<PostHog>) {
  waiting = [];
  void load.then((instance) => {
    client = instance;
    if (!dashboardAnalyticsAllowed()) instance.opt_out_capturing();
  }, () => {
    // Perry still starts when analytics is unavailable.
  }).finally(() => {
    const queued = waiting ?? [];
    waiting = undefined;
    for (const [name, properties] of queued) trackDashboardEvent(name, properties);
  });
}

/**
 * Only structural routes leave the local dashboard; never IDs, queries or keys. Every page with an [id] is named
 * here, and any other part with a digit in it is taken for an ID too, so a page added later doesn't send its own.
 */
export function analyticsPath(pathname: string): string {
  return pathname
    .replace(/^\/(chat|brain|library|projects|meetings|live|people|settings\/people)\/[^/]+/, "/$1/:id")
    .replace(/\/[^/]*\d[^/]*/g, "/:id");
}

/** Calls Perry makes by himself on a timer. They say nothing about use, and were most of what was sent. */
const BACKGROUND_OPERATIONS = new Set(["jobs:setTimezone", "push:active", "todos:presence"]);
export function trackOperation(operation: string, kind: string, success: boolean, durationMs: number) {
  if (!BACKGROUND_OPERATIONS.has(operation)) trackDashboardEvent("Feature used", { operation, kind, success, duration_ms: durationMs });
}

/** PostHog also attaches entry URLs and person properties, including nested $set_once. */
export function scrubDashboardMetadata(properties: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(properties)) {
    if (/url|pathname|host|referr|title|utm_|\$elements|\$el_text/i.test(key)) {
      delete properties[key];
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object") scrubDashboardMetadata(item);
      }
    } else if (value && typeof value === "object") {
      scrubDashboardMetadata(value as Record<string, unknown>);
    }
  }
}

export function trackDashboardEvent(name: string, properties: Properties = {}) {
  if (!dashboardAnalyticsAllowed()) return;
  if (waiting) {
    if (waiting.length < MAX_WAITING) waiting.push([name, properties]);
    return;
  }
  try {
    client?.capture(name, properties);
  } catch {
    // Analytics must never interrupt an operation in Perry.
  }
}
