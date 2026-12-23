"use client";

import { useMemo } from "react";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { boardLink } from "@/lib/board-links";
import { useSession } from "@/lib/session";
import { Notices } from "./notices";
import { WarmLink } from "./warm-link";
import { useAway, WhileAway } from "./while-away";

/**
 * What Perry has to tell that nobody asked for: what happened while the owner was away, their day, a heads-up, an offer.
 * It is kept on the Board under Updates, and the new-chat screen says so in one line. No page has it at its top.
 */
export function useNews(enabled = true) {
  const { dashboardKey } = useSession();
  const args = enabled ? { key: dashboardKey } : "skip";
  const notices = useOptionalQuery(api.notices.open, args, { missingOk: true }).value;
  const offer = useOptionalQuery(api.approvals.suggestion, args, { missingOk: true }).value;
  const { summary } = useAway();
  return useMemo(() => {
    const brief = notices?.find((notice) => notice.kind === "brief");
    const away = summary?.sections.flatMap((section) => section.lines).length ?? 0;
    return {
      /** The day in a line: the brief's first ("2 meetings, the first at 10:00"), under its "Today:". */
      day: brief?.text.split("\n").map((line) => line.replace(/^•\s*/, "").trim()).find((line) => line && line !== "Today:"),
      /** Everything else there is to read. */
      count: (notices?.length ?? 0) - (brief ? 1 : 0) + (offer ? 1 : 0) + away,
      /** Of it, what waits for the owner: something wrong only they can fix, or a rule to allow. */
      needsYou: (notices?.filter((notice) => notice.kind === "health").length ?? 0) + (offer ? 1 : 0),
    };
  }, [notices, offer, summary]);
}

/** Under the new chat's greeting: the day, and how much else there is to read. Nothing when there is neither. */
export function NewsLine() {
  const { day, count } = useNews();
  if (!day && !count) return null;
  return (
    <p className="max-w-xl text-sm text-pretty text-muted-foreground" data-news-line>
      <WarmLink href={boardLink({ tab: "updates" })} className="underline-offset-4 hover:text-foreground hover:underline">
        {day}{day && count > 0 && " · "}{count > 0 && <span className="font-medium text-primary">{count} {count === 1 ? "update" : "updates"}</span>}
      </WarmLink>
    </p>
  );
}

/** At the head of the Board's Updates. */
export function News({ className }: { className?: string }) {
  return <div className={className} data-news><WhileAway /><Notices className="grid gap-2" /></div>;
}
