import type { NoticeAction, NoticeClass } from "@/convex/lib/notices";
import { boardLink } from "./board-links";

export type OpenAction = Extract<NoticeAction, { kind: "open" }>;

/** The dashboard page an "open" action goes to. */
export function noticePath({ to, id }: OpenAction): string {
  switch (to) {
    case "engines": return "/settings/engines";
    case "apps": return "/apps";
    case "devices": return "/settings/devices";
    case "todos": return "/todos";
    case "meeting": return id ? `/meetings/${id}` : "/meetings";
    case "job": return id ? boardLink({ thread: `job:${id}`, tab: "all" }) : boardLink();
  }
}

/** What a notice is called above its words, as the phone's push calls it (convex/lib/notices.ts, NOTICE_TITLE). */
export const NOTICE_HEADING: Record<NoticeClass, string> = { health: "Perry needs you", brief: "Your day", headsUp: "Heads-up", news: "Good news" };

/**
 * A problem the health card (health-notice.tsx) already shows live, with its fix: the screens that have that card
 * don't show this notice again. Its record is still what the phone push and the pet speak from.
 */
export const shownByHealthCard = (notice: { kind: NoticeClass; actions: NoticeAction[] }): boolean =>
  notice.kind === "health" && notice.actions.some((action) => action.kind === "open" && (action.to === "engines" || action.to === "apps" || action.to === "devices"));
