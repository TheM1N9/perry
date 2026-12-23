"use client";

import { useLayoutEffect } from "react";
import { useTypewriter } from "@/hooks/use-typewriter";
import { ReplyInProgress } from "./message";
import { useLiveReply, type LiveSource } from "./use-live-reply";

/** The reply being written. Its running times write themselves from one shared second (lib/format.ts, tickText), so nothing here renders each second. */
export function LiveReply({ conversationId, onContentChange, work, workFrom, ...props }: Omit<Parameters<typeof ReplyInProgress>[0], "streaming"> & Omit<LiveSource, "work">) {
  "use memo";
  const current = useLiveReply({ conversationId, onContentChange, work, workFrom });
  const streaming = useTypewriter(current ?? "", conversationId);
  // The page follows the reply as it is revealed, not as it lands: that is what the reader is reading.
  useLayoutEffect(() => { onContentChange(); }, [streaming, onContentChange]);
  return <div data-live-reply={conversationId}>
    <ReplyInProgress {...props} work={work} workFrom={workFrom} streaming={current === undefined ? undefined : streaming} fullText={current} />
  </div>;
}
