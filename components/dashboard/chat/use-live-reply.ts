"use client";

import { useMemo, useState } from "react";
import { useOptionalQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useSession } from "@/lib/session";

/** What a reply on its way needs to read its words: its chat, and its run(s). */
export type LiveSource = {
  conversationId: Id<"conversations">;
  /** Called after each change to what is shown, so the page can follow it (the words revealed: useTypewriter). */
  onContentChange: () => void;
  work?: { runId: Id<"runs">; runIds: Id<"runs">[] };
  workFrom?: number;
};

/**
 * The words of the reply being written, all that has come of them (`current`); they are revealed at a steady pace where
 * they are shown (useTypewriter). Nothing is read for a saved reply (`live` undefined): the same row shows a reply from
 * its first word to after it is saved, so these run in every reply row, and skip.
 */
export function useLiveReply(live: LiveSource | undefined) {
  const { dashboardKey } = useSession();
  const conversationId = live?.conversationId;
  const latest = useQuery(api.turnStreams.getChatStream, conversationId ? { key: dashboardKey, id: conversationId } : "skip");
  // A finished reply's stream ends a moment before the saved reply arrives: its words stay until then, rather than
  // the page showing the runner's shorter snapshot of them in between. Only the same run's words, never a last reply's.
  const run = live?.work?.runId;
  const [held, setHeld] = useState<{ run?: string; text: string } | null>(null);
  if (latest && (!held || held.run !== run || held.text !== latest)) setHeld({ run, text: latest });
  const stream = latest ?? (held && run !== undefined && held.run === run ? held.text : latest);
  const workFrom = live?.workFrom;
  const steps = useOptionalQuery(api.dashboard.getRunSteps, live && workFrom !== undefined && live.work && stream ? { key: dashboardKey, runIds: live.work.runIds } : "skip").value;
  // The runner exposes the current text both as a stream and as commentary.
  // If that item started before the latest follow-up, its earlier activity row already shows it.
  const item = useMemo(() => {
    const text = stream?.trim();
    return steps && [...steps].reverse().find((step) => step.kind === "commentary" && step.text?.trim() === text);
  }, [steps, stream]);
  return !live || (workFrom !== undefined && item && item.startedAt < workFrom) ? undefined : stream ?? undefined;
}
