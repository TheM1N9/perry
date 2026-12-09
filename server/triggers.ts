import { readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Runtime } from "./runtime";

/**
 * What starts a job besides the clock (convex/jobs.ts, onEvent):
 *
 *   - An app's event, from Composio: a new email, a pull request. Composio
 *     sends them over its own websocket (Pusher), so nothing here has to be
 *     reachable from the internet. Subscribed only while a job waits on one.
 *   - A new file in a folder on this computer, watched with fs.watch. A file
 *     counts once it has settled (a download renamed into place, not the
 *     .crdownload while it is written).
 *
 * What should be listened for is read from the jobs whenever they change and
 * every half minute, so a job made, paused or deleted takes effect at once.
 * PERRY_TRIGGER_DRIVER names a module to use instead of Composio, for tests.
 */

type AppEvent = { instanceIds: string[]; event: string };
/** How app events arrive: subscribe, and get back how to stop. */
export type TriggerDriver = { subscribe(apiKey: string | null, onEvent: (event: AppEvent) => void): Promise<() => Promise<void>> };

const RECHECK_MS = 30_000;
/** How long a new file must sit unchanged before it counts. */
const SETTLE_MS = 1_500;
/** An event's details, as far as a run would read them. */
const EVENT_CHARS = 3_000;
/** Names of files still being written, or the system's own. */
const PARTIAL = /\.(crdownload|part|partial|download|tmp|opdownload)$|^~\$|^\.~lock|^desktop\.ini$|^\.DS_Store$|^Thumbs\.db$/i;

const internal = { internal: true };

/** A Composio event, as a run is told about it: what it was, and what came with it. */
function describe(data: { triggerSlug?: string; toolkitSlug?: string; payload?: Record<string, unknown> }): string {
  const body = JSON.stringify(data.payload ?? {}, null, 1);
  return `${data.triggerSlug ?? "An event"}${data.toolkitSlug ? ` from ${data.toolkitSlug}` : ""}\n${body.length > EVENT_CHARS ? `${body.slice(0, EVENT_CHARS)}…` : body}`;
}

async function composioDriver(): Promise<TriggerDriver> {
  const { Composio } = await import("@composio/core");
  return {
    async subscribe(apiKey, onEvent) {
      if (!apiKey) throw new Error("No Composio key.");
      // Tracking is the SDK's, not a client's: one client that leaves it on turns it on for every other (convex/composio.ts).
      const composio = new Composio({ apiKey, allowTracking: false, disableVersionCheck: true });
      await composio.triggers.subscribe(
        (data) => onEvent({ instanceIds: [data.id, data.metadata?.id].filter((id): id is string => Boolean(id)), event: describe(data) }),
        undefined,
        (error) => console.error(`[perry] Composio would not send events: ${JSON.stringify(error).slice(0, 300)}`),
      );
      return async () => { await composio.triggers.unsubscribe(); };
    },
  };
}

async function loadDriver(): Promise<TriggerDriver> {
  const custom = process.env.PERRY_TRIGGER_DRIVER;
  if (custom) return (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ pathToFileURL(custom).href)).default as TriggerDriver;
  return await composioDriver();
}

/** Watch one folder for new files; `onFile` hears each once it has settled. */
type FolderWatch = { watcher: FSWatcher; dev: number; ino: number };
function watchFolder(path: string, onFile: (file: string) => Promise<void>, onClose: () => void): FolderWatch | null {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return null;
  // What is there already is not new.
  const known = new Set(readdirSync(path));
  const settling = new Map<string, ReturnType<typeof setTimeout>>();
  const delivering = new Set<string>();
  let closed = false;
  const settle = (name: string) => {
    if (closed || PARTIAL.test(name) || delivering.has(name)) return;
    clearTimeout(settling.get(name));
    settling.set(name, setTimeout(() => {
      settling.delete(name);
      const file = join(path, name);
      let isFile = false;
      try { isFile = statSync(file).isFile(); } catch { /* gone again: handled below */ }
      // Gone again: if it comes back, it is new again.
      if (!isFile) { known.delete(name); return; }
      if (known.has(name)) return;
      delivering.add(name);
      void onFile(file).then(() => {
        if (!closed) known.add(name);
      }).catch((error) => {
        console.error(`[perry] could not queue ${file}: ${String(error)}`);
        // Leave it unknown: the next directory scan retries it.
      }).finally(() => { delivering.delete(name); });
    }, SETTLE_MS));
  };
  // fs.watch can coalesce notifications or omit the filename. Scan as a
  // fallback, without resetting the settling timers of files already seen.
  const scan = () => {
    try {
      const entries = readdirSync(path, { withFileTypes: true });
      const names = new Set(entries.map((entry) => entry.name));
      for (const name of known) if (!names.has(name)) known.delete(name);
      for (const entry of entries) {
        if (entry.isFile() && !known.has(entry.name) && !settling.has(entry.name)) settle(entry.name);
      }
    } catch (error) {
      console.error(`[perry] cannot scan ${path}: ${String(error)}`);
    }
  };
  const watcher = watch(path, (_type, name) => {
    if (name) settle(name);
    else scan();
  });
  const poll = setInterval(scan, SETTLE_MS);
  watcher.once("close", () => {
    closed = true;
    clearInterval(poll);
    for (const timer of settling.values()) clearTimeout(timer);
    settling.clear();
    known.clear();
    delivering.clear();
    onClose();
  });
  watcher.on("error", (error) => {
    console.error(`[perry] stopped watching ${path}: ${String(error)}`);
    watcher.close();
  });
  return { watcher, dev: stat.dev, ino: stat.ino };
}

/** Start listening; returns a function that stops it. */
export function runTriggers(runtime: Runtime): () => void {
  let stopped = false;
  const watchers = new Map<string, FolderWatch | null>();
  let subscription: { key: string; close: () => Promise<void> } | null = null;
  let driver: Promise<TriggerDriver> | null = null;
  let busy = false;
  let again = false;

  const onEvent = async (args: { instanceIds?: string[]; folder?: string; files?: string[]; event: string }) => {
    if (stopped) return;
    await runtime.runMutation("jobs:onEvent", args, internal);
  };

  const reconcile = async () => {
    if (stopped) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      const { folders, apps } = (await runtime.runQuery("jobs:listening", {}, internal)).value as { folders: string[]; apps: number };
      if (stopped) return;
      for (const [path, watcher] of watchers) {
        if (!folders.includes(path)) { watcher?.watcher.close(); watchers.delete(path); }
      }
      for (const path of folders) {
        // A folder that is not there yet is looked for again next time.
        try {
          const current = watchers.get(path);
          const stat = statSync(path, { throwIfNoEntry: false });
          if (current && stat?.isDirectory() && stat.dev === current.dev && stat.ino === current.ino) continue;
          current?.watcher.close();
          const watcher = watchFolder(path, (file) => onEvent({ folder: path, files: [file], event: `A new file arrived: ${file}` }), () => {
            if (watchers.get(path) === watcher) watchers.delete(path);
          });
          if (!watcher && !watchers.has(path)) console.error(`[perry] cannot watch ${path}: there is no such folder`);
          watchers.set(path, watcher);
        } catch (error) {
          watchers.delete(path);
          console.error(`[perry] cannot watch ${path}: ${String(error)}`);
        }
      }

      const key = (await runtime.runQuery("secrets:get", { name: "COMPOSIO_API_KEY" }, internal)).value as string | null;
      if (stopped) return;
      const custom = Boolean(process.env.PERRY_TRIGGER_DRIVER);
      const wanted = apps > 0 && (key || custom) ? key ?? "driver" : null;
      if (subscription && subscription.key !== wanted) {
        await subscription.close().catch(() => {});
        subscription = null;
      }
      if (wanted && !subscription && !stopped) {
        driver ??= loadDriver().catch((error) => { driver = null; throw error; });
        const loaded = await driver;
        if (stopped) return;
        const close = await loaded.subscribe(key, (event) => {
          void onEvent(event).catch((error) => console.error(`[perry] an event could not start its job: ${String(error)}`));
        });
        if (stopped) { await close(); return; }
        subscription = { key: wanted, close };
        console.log("[perry] listening for app events");
      }
    } catch (error) {
      console.error(`[perry] could not listen for events: ${String(error)}`);
    } finally {
      busy = false;
      if (again && !stopped) { again = false; void reconcile(); }
    }
  };

  const onChange = (tables: string[]) => { if (tables.includes("jobs") || tables.includes("secrets")) void reconcile(); };
  runtime.events.on("change", onChange);
  const timer = setInterval(() => void reconcile(), RECHECK_MS);
  void reconcile();

  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    runtime.events.off("change", onChange);
    for (const watcher of watchers.values()) watcher?.watcher.close();
    watchers.clear();
    void subscription?.close().catch(() => {});
    subscription = null;
  };
}
