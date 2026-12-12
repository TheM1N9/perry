"use client";

import { useEffect, useRef } from "react";
import { useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { MeetingView } from "@/convex/meetings";
import { useSession } from "@/lib/session";

/** How soon after typing stops the lines' times are sent. */
const MARKS_DELAY_MS = 1500;

/**
 * When each line of the notes was written, sent as it goes (meetings.setTyped) so the write-up can set each beside what
 * was said then. The notes themselves are saved as ever. Lines already there when the page opened have no time of ours;
 * the server keeps the one it has. A line being typed keeps the time its first words were written. What is waiting is
 * sent when the page is left.
 */
export function useTypedMarks(meetingId: MeetingView["id"], initial: string) {
  const { dashboardKey: key } = useSession();
  const setTyped = useMutation(api.meetings.setTyped);
  const send = useRef({ key, meetingId, setTyped });
  useEffect(() => { send.current = { key, meetingId, setTyped }; });
  const lines = useRef<Array<{ text: string; at: number | null }>>(initial.split("\n").filter((text) => text.trim()).map((text) => ({ text, at: null })));
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = useRef(() => {});
  useEffect(() => {
    flush.current = () => {
      clearTimeout(timer.current);
      timer.current = undefined;
      if (!dirty.current) return;
      dirty.current = false;
      const now = Date.now();
      const { key, meetingId, setTyped } = send.current;
      void setTyped({ key, id: meetingId, lines: lines.current.map(({ text, at }) => ({ text, ...(at === null ? {} : { ago: now - at }) })) }).catch(() => { dirty.current = true; });
    };
    return () => flush.current();
  }, []);
  return {
    edit(content: string) {
      const now = Date.now();
      const before = lines.current;
      const after = content.split("\n").filter((text) => text.trim());
      let head = 0;
      while (head < before.length && head < after.length && before[head].text === after[head]) head++;
      let tail = 0;
      while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail].text === after[after.length - 1 - tail]) tail++;
      lines.current = after.map((text, index) => {
        if (index < head) return before[index];
        if (index >= after.length - tail) return before[before.length - (after.length - index)];
        const old = before[index];
        // The line being typed in: a few more words, or a few fewer, on the same line.
        return old && index < before.length - tail && (text.startsWith(old.text) || old.text.startsWith(text)) ? { text, at: old.at } : { text, at: now };
      });
      dirty.current = true;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => flush.current(), MARKS_DELAY_MS);
    },
    flush: () => flush.current(),
  };
}
