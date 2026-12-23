"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { AwayRef, AwaySummary } from "@/convex/away";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { visibleInterval } from "@/lib/visible-interval";
import { LOOK_MS, wasAway } from "@/lib/away";
import { useSession } from "@/lib/session";

/** When this browser last looked (written every few minutes while the page is in front), and the gap still to be told, if it was not dismissed. */
const LOOKED = "perry:away:looked";
const PENDING = "perry:away:since";

const read = (key: string): number | null => {
  try { const value = Number(window.localStorage.getItem(key)); return value > 0 ? value : null; }
  catch { return null; }
};
const write = (key: string, value: number | null) => {
  try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, String(value)); }
  catch { /* Without browser storage the card is simply never shown. */ }
};

/**
 * From when this browser was away, or null: set when the page comes to the front after a long gap (also one left open for
 * days, which timers don't notice), kept until the card is dismissed, and so also across a reload.
 */
function useAwaySince(): [number | null, () => void] {
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => {
    const look = () => {
      if (document.visibilityState !== "visible") return;
      const last = read(LOOKED);
      const pending = read(PENDING);
      if (pending === null && wasAway(last)) { write(PENDING, last); setSince(last); }
      else if (pending !== null) setSince(pending);
      write(LOOKED, Date.now());
    };
    look();
    // Hidden, it waits: shown again it looks at once, which is how a tab left open for days finds it was away.
    return visibleInterval(look, LOOK_MS);
  }, []);
  return [since, useCallback(() => { write(PENDING, null); setSince(null); }, [])];
}

const href = (ref: AwayRef): string => {
  switch (ref.kind) {
    case "chat": return `/chat/${ref.id}`;
    case "meeting": return `/meetings/${ref.id}`;
    case "needs-you": return "/inbox";
    case "todos": return "/todos";
  }
};

type Away = { summary: AwaySummary | null; done: () => void };
const AwayContext = createContext<Away>({ summary: null, done: () => {} });
/** What happened since this browser last looked, once, after a few hours away, until it is dismissed. */
export const useAway = () => useContext(AwayContext);

/** Around every page, so a look at any of them counts; the news itself is on the Board (news.tsx). */
export function AwayProvider({ children }: { children: ReactNode }) {
  const { dashboardKey } = useSession();
  const [since, dismiss] = useAwaySince();
  const summary = useOptionalQuery(api.away.summary, since === null ? "skip" : { key: dashboardKey, since }, { missingOk: true }).value;
  const seen = useMutation(api.away.seen);
  const done = useCallback(() => { dismiss(); void seen({ key: dashboardKey, at: Date.now() }).catch(() => {}); }, [dismiss, seen, dashboardKey]);
  // Another screen told the owner already, or nothing happened: no card, and nothing to keep.
  const empty = summary !== undefined && summary.sections.length === 0;
  useEffect(() => { if (empty) dismiss(); }, [empty]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = since === null || !summary || empty ? null : summary;
  const away = useMemo(() => ({ summary: shown, done }), [shown, done]);
  return <AwayContext.Provider value={away}>{children}</AwayContext.Provider>;
}

/** The card, each line going to its thing. */
export function WhileAway({ className }: { className?: string }) {
  const { summary, done } = useAway();
  if (!summary) return null;
  return (
    <Alert variant="quiet" className={className} role="region" aria-label="While you were away">
      <AlertTitle>While you were away</AlertTitle>
      <AlertDescription>
        <div className="grid gap-2">
          {summary.sections.map((section) => (
            <div key={section.section}>
              <div className="text-xs font-medium text-muted-foreground">{section.title}</div>
              <ul className="grid gap-0.5">
                {section.lines.map((line, index) => <li key={index}><Link href={href(line.ref)} className="link">{line.text}</Link></li>)}
              </ul>
            </div>
          ))}
        </div>
      </AlertDescription>
      <AlertAction><Button size="sm" variant="outline" onClick={done}>Dismiss</Button></AlertAction>
    </Alert>
  );
}
