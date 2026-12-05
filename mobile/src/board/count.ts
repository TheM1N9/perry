/**
 * The Board tab's badge: how many decisions wait on the owner, counted as the desktop counts them
 * (components/dashboard/needs-you-count.tsx): approvals, blocked tasks' questions and replies' questions.
 * Small reads, kept while the tabs are open. Offline it keeps the last count, or the one the Board kept on the phone.
 */
import type { FunctionReference } from "convex/server";
import { useEffect, useState } from "react";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { readCachedBoard } from "./cache";

/** A read that leaves no badge when it fails, rather than taking the tabs down: the Board itself says what went wrong. */
function useQuiet<Q extends FunctionReference<"query", "public">>(query: Q, key: string) {
  // The hook has run before anything throws, so catching keeps the hooks' order.
  try { return useOptionalQuery(query, { key } as Q["_args"]).value as Q["_returnType"] | undefined; } catch { return undefined; }
}

export function useNeedsYouBadge(key: string, serverId: string): string | undefined {
  const approvals = useQuiet(api.approvals.pendingCount, key);
  const inbox = useQuiet(api.dashboard.getInbox, key);
  const questions = useQuiet(api.questions.pendingCount, key);
  const live = approvals === undefined || inbox === undefined || questions === undefined ? undefined
    : approvals + inbox.filter((item) => item.kind === "question").length + questions;
  // The last count read, held while the reads are out ("storing information from previous renders").
  const [last, setLast] = useState<number | undefined>(undefined);
  if (live !== undefined && live !== last) setLast(live);
  // Before any read, the Board kept from an earlier launch: what it listed as needing you, less results to review.
  const [kept, setKept] = useState<number | undefined>(undefined);
  useEffect(() => {
    let current = true;
    void readCachedBoard(serverId).then((lanes) => { if (current) setKept(lanes ? lanes.needs.filter((need) => need.kind !== "review").length : undefined); });
    return () => { current = false; };
  }, [serverId]);
  const count = live ?? last ?? kept ?? 0;
  return count === 0 ? undefined : count > 9 ? "9+" : String(count);
}
