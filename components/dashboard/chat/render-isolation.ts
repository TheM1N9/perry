"use client";

import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

/**
 * Stable event identity, with the handler from the latest committed render. Set in an insertion effect, which runs
 * before any layout effect in the tree, so a child's layout effect that calls it already sees this render's handler.
 */
export function useChatEvent<Args extends unknown[], Result>(handler: (...args: Args) => Result) {
  const current = useRef(handler);
  useInsertionEffect(() => { current.current = handler; });
  return useCallback((...args: Args) => current.current(...args), []);
}

/** Whether two records from JSON are the same: each field the same value, or the same JSON where it holds more. */
function sameRecord(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const one = a as Record<string, unknown>, other = b as Record<string, unknown>;
  const keys = Object.keys(one);
  if (keys.length !== Object.keys(other).length) return false;
  for (const key of keys) {
    const value = one[key], next = other[key];
    if (value === next) continue;
    if (!value || !next || typeof value !== "object" || typeof next !== "object" || JSON.stringify(value) !== JSON.stringify(next)) return false;
  }
  return true;
}

/** JSON query payloads have no row identities after a changed response. One map lookup and a field-by-field compare per
 * record keeps unchanged rows, in linear work: a chat read back 2,000 messages serialized them all on every page. */
export function useStableRecords<T>(records: T[], key: (record: NoInfer<T>) => string): T[] {
  const committed = useRef(new Map<string, T>());
  const result = useMemo(() => {
    const next = new Map<string, T>();
    const values = records.map((record) => {
      const id = key(record);
      const previous = committed.current.get(id);
      const value = previous !== undefined && sameRecord(previous, record) ? previous : record;
      next.set(id, value);
      return value;
    });
    return { next, values };
  }, [records, key]);
  useLayoutEffect(() => { committed.current = result.next; }, [result]);
  return result.values;
}

/** Wake only when time changes the screen. Select at render so a deadline
 * crossed before effect setup still wakes once. */
export function useChatDeadline(deadlines: Array<number | undefined>) {
  const [revision, wake] = useState(0);
  const now = Date.now();
  const next = Math.min(...deadlines.filter((time): time is number => time !== undefined && time > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => wake((value) => value + 1), Math.min(Math.max(1, next - Date.now()), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [next, revision]);
  return revision;
}
