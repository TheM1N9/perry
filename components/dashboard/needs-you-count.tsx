"use client";

import { useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { useSession } from "@/lib/session";
import { useNews } from "./news";

/** Decisions still waiting: approvals, task questions and native chat questions. */
export function useNeedsYouCount(enabled = true): number {
  const { dashboardKey } = useSession();
  const args = enabled ? { key: dashboardKey } : "skip";
  const approvals = useQuery(api.approvals.pendingCount, args);
  const inbox = useQuery(api.dashboard.getInbox, args);
  const questions = useQuery(api.questions.pendingCount, args);
  const { needsYou } = useNews(enabled);
  return needsYou + (approvals ?? 0) + (inbox ?? []).filter(item => item.kind === "question").length + (questions ?? 0);
}
