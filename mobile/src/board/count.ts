/**
 * The Board tab's badge: how many decisions wait on the owner, counted as the desktop counts them
 * (components/dashboard/needs-you-count.tsx): approvals, blocked tasks' questions and replies' questions.
 * Small reads, kept while the tabs are open.
 */
import type { FunctionReference } from "convex/server";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";

/** A read that leaves no badge when it fails, rather than taking the tabs down: the Board itself says what went wrong. */
function useQuiet<Q extends FunctionReference<"query", "public">>(query: Q, key: string) {
  // The hook has run before anything throws, so catching keeps the hooks' order.
  try { return useOptionalQuery(query, { key } as Q["_args"]).value as Q["_returnType"] | undefined; } catch { return undefined; }
}

export function useNeedsYouBadge(key: string): string | undefined {
  const approvals = useQuiet(api.approvals.pendingCount, key);
  const inbox = useQuiet(api.dashboard.getInbox, key);
  const questions = useQuiet(api.questions.pendingCount, key);
  const count = (approvals ?? 0) + (inbox ?? []).filter((item) => item.kind === "question").length + (questions ?? 0);
  return count === 0 ? undefined : count > 9 ? "9+" : String(count);
}
