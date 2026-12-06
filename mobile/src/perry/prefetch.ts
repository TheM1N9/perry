/**
 * Reads a screen is likely to open next, asked quietly ahead, one at a time so nothing the owner opens meanwhile waits
 * behind them. Each answer stays in the client's memory as any closed screen's does (provider.tsx, IDLE), so the
 * screen opened paints it at once while Perry is asked again. Nothing is written to disk.
 */
import { useEffect } from "react";
import { useConnection, useConvex } from "@/client/react";

/** A read that does not answer in this long is let go, and the next one asked. */
const READY_WAIT_MS = 5_000;

export type Read = { name: string; args: Record<string, unknown> };

/**
 * Asks `reads` in order while `enabled`, those not already in memory. Again each time the change stream opens: the
 * client lets go of what no screen shows then (a vault change may have been missed), as after the app was away.
 */
export function usePrefetch(reads: Read[], enabled: boolean) {
  const client = useConvex();
  const connected = useConnection() === "connected";
  const wanted = JSON.stringify(reads);
  useEffect(() => {
    if (!enabled || !connected) return;
    const queue = JSON.parse(wanted) as Read[];
    if (!queue.length) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let release = () => {};
    const next = () => {
      release();
      clearTimeout(timer);
      if (cancelled) return;
      const read = queue.shift();
      if (!read) return;
      const done = () => { const state = client.snapshot(read.name, read.args); return state.loaded || Boolean(state.error); };
      if (done()) return next();
      // Let go once answered: the client keeps the answer for when the screen asks.
      const stop = client.subscribe(read.name, read.args, () => { if (done()) next(); }, { background: true });
      release = () => { release = () => {}; stop(); };
      timer = setTimeout(next, READY_WAIT_MS);
    };
    next();
    return () => { cancelled = true; clearTimeout(timer); release(); };
  }, [client, wanted, enabled, connected]);
}
