"use client";

import { RotateCwIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useAction } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { errorText } from "@/lib/format";
import { useDashboardKey } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/** The desktop app looks for the request every couple of seconds, then stops and starts Perry: well within this. */
const NOT_PICKED_UP_MS = 25_000;

/**
 * "Restart Perry to finish updating", for a `perry run` older than the rest of
 * Perry (convex/updates.ts, supervisorBehind): the one thing that brings it up
 * to date. The button has the desktop app on Perry's computer do its menu's
 * Restart Perry; the page goes away and comes back with Perry, and this with
 * it. Left mounted after that, nothing picked the request up, and it says
 * where the same button is.
 */
export function RestartToFinish({ children, onAsked }: { children?: ReactNode; onAsked?: () => void }) {
  const key = useDashboardKey();
  const restart = useAction(api.updates.restartPerry);
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const [unanswered, setUnanswered] = useState(false);

  useEffect(() => {
    if (!askedAt) return;
    const timer = setTimeout(() => setUnanswered(true), Math.max(0, askedAt + NOT_PICKED_UP_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [askedAt]);

  const ask = async () => {
    setUnanswered(false);
    try {
      await restart({ key });
      setAskedAt(Date.now());
      onAsked?.();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  return (
    <div className="flex flex-wrap items-start gap-3 rounded-md border border-warning/35 bg-warning-soft p-3 text-sm" role="status" data-restart-to-finish={unanswered ? "unanswered" : askedAt ? "asked" : "ready"}>
      <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium">Restart Perry to finish updating</p>
        <p className="mt-0.5 text-pretty text-muted-foreground">
          {unanswered ? "The Perry app on this computer didn’t pick that up. Open it, then choose Restart Perry in its menu."
            : askedAt ? "Restarting Perry. This page comes back when he does."
            : children ?? "Part of Perry is still running the version from before the update."}
        </p>
      </div>
      <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={Boolean(askedAt) && !unanswered} onClick={() => void ask()} data-restart-perry>
        {askedAt && !unanswered ? <Spinner /> : <RotateCwIcon />}Restart Perry
      </Button>
    </div>
  );
}
