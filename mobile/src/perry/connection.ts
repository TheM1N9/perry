/**
 * The connection to the paired server: probe it, check the key, hold the one
 * change stream, and start over with backoff when it drops. Runs until its
 * signal is aborted (the app going to the background, unpairing, a retry).
 */
import { BackendError, type BackendClient } from "@/client/backend";
import { api } from "@/convex/_generated/api";
import { probeServer, type Gate, type ServerVersion } from "./server";

export type Connection =
  | { status: "connecting" }
  | { status: "online"; version: ServerVersion }
  /** It was just there, or answers without being ready. */
  | { status: "restarting" }
  | { status: "offline"; reason: string }
  /** The key may not be sent: another Perry answers at this address. */
  | { status: "unauthorized"; reason: string }
  | { status: "outdated"; reason: string };

const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
const OUTDATED_RECHECK_MS = 60_000;
/** For this long after the stream drops, a server that cannot be reached counts as restarting. */
const RESTART_GRACE_MS = 30_000;
const STREAM_OPEN_TIMEOUT_MS = 15_000;
const CHECK_TIMEOUT_MS = 10_000;

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
    if (signal.aborted) done();
  });
}

/** Resolves when the change stream drops, never opens, or the signal aborts; the stream is closed by then. */
function holdStream(client: BackendClient, gate: Gate, signal: AbortSignal, connected: () => void) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    // A stream a screen started while the gate was shut may be waiting out its own delay.
    client.suspend();
    gate.stream = true;
    const done = () => {
      clearTimeout(timer);
      stop();
      signal.removeEventListener("abort", done);
      gate.stream = false;
      client.suspend();
      resolve();
    };
    const timer = setTimeout(done, STREAM_OPEN_TIMEOUT_MS);
    const stop = client.subscribeConnection(() => {
      if (client.connectionSnapshot() !== "connected") return done();
      clearTimeout(timer);
      connected();
    });
    signal.addEventListener("abort", done);
  });
}

export async function watchConnection(options: {
  url: string;
  serverId: string;
  key: string;
  client: BackendClient;
  gate: Gate;
  signal: AbortSignal;
  report: (connection: Connection) => void;
}) {
  const { url, serverId, key, client, gate, signal, report } = options;
  let attempt = 0;
  let droppedAt = -Infinity;
  const problem = (reason: string, restarting = false) => report(restarting || Date.now() - droppedAt < RESTART_GRACE_MS ? { status: "restarting" } : { status: "offline", reason });
  try {
    while (!signal.aborted) {
      gate.calls = false;
      const probe = await probeServer(url, signal);
      if (signal.aborted) break;
      let delay = BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)]! * (0.8 + Math.random() * 0.4);
      if (probe.kind === "outdated") {
        report({ status: "outdated", reason: probe.reason });
        delay = OUTDATED_RECHECK_MS;
      } else if (probe.kind !== "ok") {
        problem(probe.reason, probe.kind === "restarting");
        if (probe.kind === "restarting") delay = probe.retryAfterMs ?? delay;
      } else if (probe.version.serverId !== serverId) {
        report({ status: "unauthorized", reason: "A different Perry answers at this address. Pair again to use it." });
        return;
      } else {
        gate.calls = true;
        try {
          // A refused key is handled by the fetch itself (back to pairing).
          await client.call(api.pause.status, { key }, { signal, timeoutMs: CHECK_TIMEOUT_MS });
          let opened = false;
          await holdStream(client, gate, signal, () => { opened = true; attempt = 0; report({ status: "online", version: probe.version }); });
          if (signal.aborted) break;
          if (opened) {
            droppedAt = Date.now();
            delay = BACKOFF_MS[0]!;
          }
          problem("Perry answers, but live updates cannot be opened.");
        } catch (error) {
          if (signal.aborted) break;
          problem(error instanceof Error ? error.message : String(error), error instanceof BackendError && [502, 503, 504].includes(error.status));
          if (error instanceof BackendError && error.retryAfterMs && Number.isFinite(error.retryAfterMs)) delay = error.retryAfterMs;
        }
      }
      await wait(delay, signal);
    }
  } finally {
    gate.calls = false;
  }
}

