/**
 * A list as Perry sends it, else the last one seen this launch, else the copy kept from an earlier launch: what the
 * Library's views paint from (the To-dos tab's pattern, app/(paired)/(tabs)/todos/index.tsx). The kept copy is
 * written a few seconds after the list last changed, or at once when the list stops being read (the tab out of focus,
 * the other view picked) or the screen goes.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const KEEP_AFTER_MS = 3000;

export function useKept<T>(live: T | undefined, serverId: string, read: (serverId: string) => Promise<T | null>, write: (serverId: string, value: T) => void): T | null {
  const last = useRef<T | null>(null);
  if (live !== undefined) last.current = live;
  const [kept, setKept] = useState<T | null>(null);
  useEffect(() => {
    let current = true;
    void read(serverId).then((saved) => { if (current) setKept(saved); });
    return () => { current = false; };
  }, [serverId, read]);
  // Live answers are immutable. The writer caps the list before serializing it.
  const pending = useRef<(() => void) | null>(null);
  const flush = useCallback(() => { const save = pending.current; pending.current = null; save?.(); }, []);
  useEffect(() => {
    if (live === undefined) return;
    pending.current = () => write(serverId, live);
    const timer = setTimeout(flush, KEEP_AFTER_MS);
    return () => clearTimeout(timer);
  }, [serverId, live, write, flush]);
  useEffect(() => { if (live === undefined) flush(); }, [live, flush]);
  useEffect(() => flush, [flush]);
  return live ?? last.current ?? kept;
}
