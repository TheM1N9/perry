import type { Runtime } from "./runtime";
import type { SyncEngine } from "./sync/engine";

/**
 * The backend as it runs, for route handlers, without importing it (issue
 * #401). Next bundles instrumentation.ts, the App Router's route handlers and
 * the Pages Router's API routes separately, so each that imports
 * server/index.ts carries, and loads, a copy of its own of the whole backend:
 * every module in convex/, beside the one instrumentation started. The one
 * running is on globalThis (server/index.ts); this reads it. Next finishes
 * instrumentation's register() before it serves a request, so it is there.
 */
type Live = { __perry?: { runtime: Runtime; sync?: SyncEngine; shutdown?: AbortSignal; anywhereMark?: string } };

export function backend(): Runtime {
  const live = (globalThis as Live).__perry;
  if (!live) throw new Error("Perry's backend has not started.");
  return live.runtime;
}

/** The sync engine, once the backend has started; null before. */
export function syncEngine(): SyncEngine | null {
  return (globalThis as Live).__perry?.sync ?? null;
}

/** What the worker that answers phones from anywhere marks its requests with now (server/anywhere.ts); unset while none runs. */
export function anywhereMark(): string | undefined {
  return (globalThis as Live).__perry?.anywhereMark;
}

/** Aborted when the production dashboard starts draining (SIGINT or SIGTERM), so event streams end; see server/index.ts. */
export function dashboardShutdownSignal(): AbortSignal | undefined {
  return (globalThis as Live).__perry?.shutdown;
}
