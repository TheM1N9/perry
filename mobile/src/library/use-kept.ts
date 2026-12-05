/**
 * A list as Perry sends it, else the last one seen this launch, else the copy kept from an earlier launch: what the
 * Library's views paint from (the To-dos tab's pattern, app/(paired)/(tabs)/todos/index.tsx). The kept copy is
 * written a few seconds after the list last changed.
 */
import { useEffect, useMemo, useRef, useState } from "react";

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
  const json = useMemo(() => live !== undefined ? JSON.stringify(live) : null, [live]);
  useEffect(() => {
    if (json === null) return;
    const timer = setTimeout(() => write(serverId, JSON.parse(json) as T), KEEP_AFTER_MS);
    return () => clearTimeout(timer);
  }, [serverId, json, write]);
  return live ?? last.current ?? kept;
}
