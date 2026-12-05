import type { BoardStatus } from "@/convex/board";
import { cn } from "@/lib/utils";

/*
 * Where a piece of work stands, as one small ring that fills as the work moves along: an empty ring waits its turn,
 * a dashed one is held up, a half-filled one is being worked on, a nearly full one has a result to look at, a full one
 * with a tick is done, and one with a cross failed. "Needs you" is the ring with a dot in it, in the attention colour.
 * The colour is a token, so it follows light and dark.
 */

const TONE: Record<BoardStatus, string> = {
  waiting: "text-warning",
  queued: "text-muted-foreground",
  working: "text-foreground",
  review: "text-success",
  blocked: "text-muted-foreground",
  failed: "text-destructive",
  done: "text-success",
};

/** A pie slice of radius 4 from twelve o'clock, clockwise, `fraction` of the way round, centred on 8,8 inside the ring. */
function slice(fraction: number): string {
  const angle = fraction * 2 * Math.PI;
  const x = 8 + 4 * Math.sin(angle), y = 8 - 4 * Math.cos(angle);
  return `M8 8 V4 A4 4 0 ${fraction > 0.5 ? 1 : 0} 1 ${x.toFixed(3)} ${y.toFixed(3)} Z`;
}

export function StatusRing({ status, className }: { status: BoardStatus; className?: string }) {
  const ring = <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" {...(status === "blocked" ? { strokeDasharray: "2.2 2.2" } : {})} />;
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-3.5 shrink-0", TONE[status], className)} data-ring={status}>
      {status === "done" || status === "failed" ? <>
        <circle cx="8" cy="8" r="7" fill="currentColor" />
        <path d={status === "done" ? "M5 8.2 7.1 10.2 11 6" : "M5.6 5.6 10.4 10.4M10.4 5.6 5.6 10.4"} fill="none" stroke="var(--background)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </> : <>
        {ring}
        {status === "working" && <path d={slice(0.5)} fill="currentColor" />}
        {status === "review" && <path d={slice(0.75)} fill="currentColor" />}
        {status === "waiting" && <circle cx="8" cy="8" r="2.25" fill="currentColor" />}
      </>}
    </svg>
  );
}

/** The colour a status is drawn in, for a column's heading or a count beside it. */
export const statusTone = (status: BoardStatus) => TONE[status];
