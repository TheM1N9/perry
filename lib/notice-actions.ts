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
export const NOTICE_HEADING: Record<NoticeClass, string> = { health: "Perry needs you", brief: "Your day", recap: "Your week with Perry", headsUp: "Heads-up", news: "Good news" };
