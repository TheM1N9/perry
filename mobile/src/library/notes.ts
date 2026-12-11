/**
 * Notes typed while the phone records (Library → Meetings → Record). The words go onto the meeting's page and each line
 * is sent with how long ago it was written (convex/meetings.ts setPhoneNotes), as the dashboard sends its own
 * (components/dashboard/screens/meetings.tsx useTypedMarks), so the write-up can set each beside what was said then.
 *
 * Sent a moment after typing stops, and when the app leaves the screen or Stop is pressed. Only notes not yet sent are
 * kept on the phone, one small file: it is there if the app is closed during the recording, is sent the next time the
 * Record screen opens, and is deleted as soon as Perry has it.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useConvex } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { clearKept, readKept, readKeptNow, writeKept } from "~/chats/kept";
import { isMissingFunction } from "~/perry/skew";

/** How soon after typing stops the notes are sent, and written to the phone. */
const SEND_DELAY_MS = 1500;
const KEEP_DELAY_MS = 400;
/** The longest the notes can be (Perry's pages hold more; this keeps what is held and sent small). */
export const NOTES_MAX_CHARS = 20_000;

const KEPT = "recording-notes";

type Line = { text: string; at: number | null };
type Kept = { serverId: string; id: string; from?: string; content: string; lines: Array<{ text: string; at: number | null }> };

/** The lines after an edit: those untouched keep their times, a line being typed in keeps the time of its first words, a new one is stamped `now`. */
export function editLines(before: Line[], content: string, now: number): Line[] {
  const after = content.split("\n").filter((text) => text.trim());
  let head = 0;
  while (head < before.length && head < after.length && before[head]!.text === after[head]) head++;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail]!.text === after[after.length - 1 - tail]) tail++;
  return after.map((text, index) => {
    if (index < head) return before[index]!;
    if (index >= after.length - tail) return before[before.length - (after.length - index)]!;
    const old = before[index];
    return old && index < before.length - tail && (text.startsWith(old.text) || old.text.startsWith(text)) ? { text, at: old.at } : { text, at: now };
  });
}

/** Forgets the kept notes, unless they are another recording's by now. */
const forget = (id: string) => { if (readKeptNow<Kept>(KEPT)?.id === id) clearKept(KEPT); };

const payload = (content: string, lines: Line[], now: number) => ({ content, lines: lines.map(({ text, at }) => ({ text, ...(at === null ? {} : { ago: Math.max(0, now - at) }) })) });

/** Notes left on the phone by a recording that ended before they were sent: sent once, then forgotten. */
export function useSendKeptNotes(serverId: string, key: string, idle: boolean) {
  const client = useConvex();
  useEffect(() => {
    if (!idle) return;
    let live = true;
    void (async () => {
      const kept = await readKept<Kept>(KEPT);
      if (!live || !kept || kept.serverId !== serverId) return;
      try {
        await client.mutation(api.meetings.setPhoneNotes, { key, id: kept.id as Id<"meetings">, from: kept.from ?? "", ...payload(kept.content, kept.lines, Date.now()) });
        forget(kept.id);
      } catch (error) {
        // A Perry that cannot take them, or a recording it no longer has, never will; anything else is tried again next time.
        if (isMissingFunction(error)) forget(kept.id);
      }
    })();
    return () => { live = false; };
  }, [client, serverId, key, idle]);
}

/** The notes of the recording `id`: `text` for the box, `edit` for its changes, `flush` to send what is waiting (Stop calls it). */
export function useRecordingNotes(serverId: string, key: string, id: string) {
  const client = useConvex();
  const [text, setText] = useState("");
  const [unsupported, setUnsupported] = useState(false);
  const [changed, setChanged] = useState(false);
  const state = useRef({ content: "", lines: [] as Line[], version: 0, sentVersion: 0, from: "", unsupported: false, work: null as Promise<void> | null });
  const send = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keep = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const writeNow = useCallback(() => {
    clearTimeout(keep.current);
    keep.current = undefined;
    const now = state.current;
    if (now.version !== now.sentVersion) writeKept(KEPT, { serverId, id, from: now.from, content: now.content, lines: now.lines } satisfies Kept);
  }, [serverId, id]);

  const flush = useCallback((): Promise<void> => {
    clearTimeout(send.current);
    send.current = undefined;
    const now = state.current;
    // One send at a time; a change made during it is sent after it.
    if (now.work) return now.work.then(flush);
    if (now.version === now.sentVersion || now.unsupported) return Promise.resolve();
    const version = now.version;
    const content = now.content;
    const work = client.mutation(api.meetings.setPhoneNotes, { key, id: id as Id<"meetings">, from: now.from, ...payload(content, now.lines, Date.now()) }).then((written) => {
      // The page was changed on the computer meanwhile: the notes here are not put over it.
      if (!written) { now.unsupported = true; setChanged(true); return; }
      now.from = content;
      now.sentVersion = version;
      if (now.version === version) { clearTimeout(keep.current); keep.current = undefined; forget(id); }
    }, (error) => {
      if (isMissingFunction(error)) { now.unsupported = true; setUnsupported(true); }
    }).finally(() => { now.work = null; });
    now.work = work;
    return work;
  }, [client, key, id]);

  const edit = useCallback((content: string) => {
    setText(content);
    const now = state.current;
    now.content = content;
    now.lines = editLines(now.lines, content, Date.now());
    now.version += 1;
    clearTimeout(send.current);
    send.current = setTimeout(() => void flush(), SEND_DELAY_MS);
    clearTimeout(keep.current);
    keep.current = setTimeout(writeNow, KEEP_DELAY_MS);
  }, [flush, writeNow]);

  // The app leaving the screen (home, another app, the lock screen) writes and sends what is waiting; each stops with the screen.
  useEffect(() => {
    const change = AppState.addEventListener("change", (next) => {
      if (next === "active") return;
      writeNow();
      void flush();
    });
    return () => {
      change.remove();
      clearTimeout(send.current);
      clearTimeout(keep.current);
      writeNow();
      void flush();
    };
  }, [flush, writeNow]);

  return { text, edit, flush, unsupported, changed };
}
