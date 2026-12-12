"use client";

import { useLayoutEffect, useMemo, useState } from "react";
import { useOptionalQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useTypewriter } from "@/hooks/use-typewriter";
import { useSession } from "@/lib/session";
import { ReplyInProgress } from "./message";

/** The reply being written. Its running times write themselves from one shared second (lib/format.ts, tickText), so nothing here renders each second. */
export function LiveReply({ conversationId, onContentChange, work, workFrom, ...props }: Omit<Parameters<typeof ReplyInProgress>[0], "streaming"> & {
  conversationId: Id<"conversations">;
  onContentChange: () => void;
}) {
  "use memo";
  const { dashboardKey } = useSession();
  const latest = useQuery(api.turnStreams.getChatStream, { key: dashboardKey, id: conversationId });
  // A finished reply's stream ends a moment before the saved reply arrives: its words stay until then, rather than
  // the page showing the runner's shorter snapshot of them in between. Only the same run's words, never a last reply's.
  const run = work?.runId;
  const [held, setHeld] = useState<{ run?: string; text: string } | null>(null);
  if (latest && (!held || held.run !== run || held.text !== latest)) setHeld({ run, text: latest });
  const stream = latest ?? (held && run !== undefined && held.run === run ? held.text : latest);
  const steps = useOptionalQuery(api.dashboard.getRunSteps, workFrom !== undefined && work && stream ? { key: dashboardKey, runIds: work.runIds } : "skip").value;
  // The runner exposes the current text both as a stream and as commentary.
  // If that item started before the latest follow-up, its earlier activity row already shows it.
  const item = useMemo(() => {
    const text = stream?.trim();
    return steps && [...steps].reverse().find((step) => step.kind === "commentary" && step.text?.trim() === text);
  }, [steps, stream]);
  const current = workFrom !== undefined && item && item.startedAt < workFrom ? undefined : stream ?? undefined;
  const streaming = useTypewriter(current ?? "", conversationId);
  // The page follows the reply as it is revealed, not as it lands: that is what the reader is reading.
  useLayoutEffect(() => { onContentChange(); }, [streaming, onContentChange]);
  return <div data-live-reply={conversationId}>
    <ReplyInProgress {...props} work={work} workFrom={workFrom} streaming={current === undefined ? undefined : streaming} fullText={current} />
  </div>;
}
