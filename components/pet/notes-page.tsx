"use client";

import { ChevronLeftIcon, ChevronRightIcon, ChevronUpIcon, CopyIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { MeetingView } from "@/convex/meetings";
import type { NoteView } from "@/convex/notes";
import { describe } from "@/convex/lib/shortcuts";
import { clockOf } from "@/convex/lib/meetings";
import { copyText, errorText } from "@/lib/format";
import { useDashboardKey } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/dashboard/chat/markdown";
import { useNoteSaves } from "@/components/notes/use-note-saves";
import { useTypedMarks } from "@/components/notes/typed-marks";
import type { ListeningState } from "./meetings";
import { PetTip } from "./tip";

/**
 * What the header's Notes button opens: one sheet over the tabs, with "‹ Chat" (and Esc) the only way back. Four moods
 * of the same page: nothing happening (a pad with the cursor in it, the next meeting as plain text, one round red
 * button to start listening), listening (the same pad; what was heard is one faded line that opens upward; the round
 * button is now the stop square, in the same place), writing up, and written up (the summary in place, your own notes
 * kept under it, next steps already on the to-do list).
 *
 * The pad is a plain text box. Before listening it is kept on this computer; once a meeting exists its words are the
 * meeting's page, saved as the dashboard saves them (use-note-saves.ts), with each line's time kept for the write-up.
 */

export type CalendarMeeting = { eventId: string; title: string; startsAt: number; endsAt: number; joinUrl?: string };
export type NotesAsk = { title?: string; eventId?: string };

/** A meeting counts as "this one" from this long before it starts, until it ends. */
const NEARLY_MS = 10 * 60_000;
/** Lines of what was heard, kept for the expanded list. The server sends no more. */
const HEARD_LINES = 30;

/** The calendar meeting a new note is named for: the one on now, or starting within minutes. */
export function meetingFor(calendar: readonly CalendarMeeting[] | undefined, now: number): CalendarMeeting | undefined {
  return calendar?.find((event) => now >= event.startsAt - NEARLY_MS && now < event.endsAt);
}

function nextLine(calendar: readonly CalendarMeeting[] | undefined, now: number): string | null {
  const event = calendar?.find((item) => item.endsAt > now);
  if (!event) return null;
  if (event.startsAt <= now) return `Now: ${event.title}`;
  const minutes = Math.ceil((event.startsAt - now) / 60_000);
  const when = minutes < 60 ? `in ${minutes} min` : `at ${new Date(event.startsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  return `Next: ${event.title} · ${when}`;
}

export function PetNotesPage({ state, viewId, backLabel, onBack, pad, onPad, calendar, now, hotkey, clock, onStart, onStop, onOpenApp }: {
  state: ListeningState;
  /** The meeting this page shows: the one being heard, or the one just ended or opened from the bell. None: a fresh pad. */
  viewId: string | null;
  backLabel: string;
  onBack: () => void;
  /** The pad before listening starts, kept by the pet. */
  pad: string;
  onPad: (text: string) => void;
  calendar: readonly CalendarMeeting[] | undefined;
  now: number;
  hotkey: string | null;
  /** The running time, which writes itself (pet.tsx's Ticking). */
  clock: ReactNode;
  onStart: (ask: NotesAsk) => void;
  onStop: () => void;
  onOpenApp: (path: string) => void;
}) {
  const key = useDashboardKey();
  const listening = state.phase === "starting" || state.phase === "listening";
  // While listening, the page is the meeting being heard (none yet while it starts), whatever it showed before.
  const shownId = listening ? state.id ?? null : viewId;
  const meeting = useQuery(api.meetings.get, shownId ? { key, id: shownId } : "skip");
  const event = meetingFor(calendar, now);
  const [title, setTitle] = useState("");
  const keys = hotkey ? describe(hotkey, /Mac/.test(navigator.platform)) : null;
  // A finished or still-written-up meeting is the page; while listening, the page is what is being heard.
  // A meeting that is gone (abandoned, deleted) is no write-up to wait for: the page is a fresh pad again.
  const stopped = Boolean(shownId) && !listening && meeting !== null;
  const written = stopped && meeting?.status === "done";
  const failed = stopped && meeting?.status === "failed";
  const writing = stopped && !written && !failed;
  const start = () => onStart(title.trim() ? { title: title.trim(), ...(event ? { eventId: event.eventId } : {}) } : event ? { title: event.title, eventId: event.eventId } : {});

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="notes-page">
      <div className="flex h-[34px] flex-none items-center gap-1 pr-3 pl-2">
        <button type="button" onClick={onBack} aria-label={`Back to ${backLabel}`}
          className="inline-flex h-7 items-center rounded-lg pr-2 pl-0.5 text-[13.5px] font-medium text-primary outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/40">
          <ChevronLeftIcon className="size-[18px]" aria-hidden />{backLabel}
        </button>
        <span className="flex-1" />
        {written && meeting && <CopyNotes meeting={meeting} />}
        {!stopped && !listening && pad.trim() && <span className="pr-1 text-xs text-muted-foreground">Saved</span>}
      </div>
      {shownId && meeting ? (
        <TitleField id={meeting.id} saved={meeting.title} editable={listening || written} />
      ) : (
        <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Untitled note" aria-label="Note title" autoComplete="off" spellCheck={false}
          className="block w-full flex-none rounded-lg bg-transparent px-4 pt-1 pb-0.5 text-base font-semibold leading-tight tracking-[-0.01em] outline-none placeholder:font-medium placeholder:text-muted-foreground/75 focus-visible:shadow-[inset_0_-1.5px_0_var(--color-ring)]" />
      )}
      {!stopped && !listening && <p className="min-h-5 flex-none px-4 pb-1 text-[12.5px] text-muted-foreground">{nextLine(calendar, now) ?? ""}</p>}
      {stopped && meeting && <p className="min-h-5 flex-none px-4 pb-1 text-[12.5px] text-muted-foreground">{writing ? "Writing up…" : metaOf(meeting)}</p>}

      {!stopped && (state.phase === "listening" && shownId && meeting?.noteId
        ? <LivePad meetingId={meeting.id} noteId={meeting.noteId} pad={pad} onPad={onPad} />
        : <Pad value={pad} onChange={onPad} />)}
      {listening && <Heard id={state.id ?? null} />}
      {!stopped && (
        <div className="flex min-h-16 flex-none items-center gap-3 border-t bg-muted/50 px-4 py-2.5">
          {listening ? (
            <>
              <div className="flex min-w-0 flex-1 items-center gap-2.5 text-[15px] font-semibold">
                <i aria-hidden className="size-2 flex-none rounded-full bg-destructive motion-safe:animate-pulse" />
                <span className="nums" role="timer" aria-label="Time taking notes">{state.phase === "starting" ? "Starting…" : clock}</span>
                {state.phase === "listening" && <Meter />}
              </div>
              <PetTip side="top" label={`Stop taking notes${keys ? ` (${keys})` : ""}`}>
                <button type="button" onClick={onStop} aria-label={state.phase === "starting" ? "Cancel taking notes" : "Stop taking notes"}
                  className="relative grid size-[46px] flex-none place-items-center rounded-full border-2 border-foreground/25 outline-none hover:brightness-90 focus-visible:ring-3 focus-visible:ring-ring/40">
                  <SquareIcon aria-hidden className="size-4 rounded-[5px] fill-destructive text-destructive" />
                </button>
              </PetTip>
            </>
          ) : (
            <>
              <div className="min-w-0 flex-1 leading-tight">
                <b className="block text-[13.5px] font-semibold">Start listening</b>
                <small className="block text-xs text-muted-foreground">Mic and computer sound{keys ? ` · ${keys}` : ""}</small>
              </div>
              <PetTip side="top" label={`Start listening${keys ? ` (${keys})` : ""}: records your mic and the computer's sound, then writes who said what and the next steps.`}>
                <button type="button" onClick={start} aria-label="Start listening"
                  className="relative grid size-[46px] flex-none place-items-center rounded-full border-2 border-foreground/25 outline-none focus-visible:ring-3 focus-visible:ring-ring/40 [&:hover>i]:brightness-90">
                  <i aria-hidden className="size-[30px] rounded-full bg-destructive" />
                </button>
              </PetTip>
            </>
          )}
        </div>
      )}
      {stopped && !meeting && <Document><Skeleton /></Document>}
      {writing && meeting && <Document><Skeleton /><YourNotes text={meeting.thoughts} /></Document>}
      {failed && meeting && (
        <Document>
          <p role="alert" className="text-sm text-destructive">{meeting.error ?? "Perry couldn't write this up."}</p>
          <Retry id={meeting.id} />
        </Document>
      )}
      {written && meeting && <WrittenUp meeting={meeting} onOpenApp={onOpenApp} />}
    </div>
  );
}

/** "Today 2:00–2:34 PM · 34 min · You, Dana, Tom". */
function metaOf(meeting: MeetingView): string {
  const at = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = new Date(meeting.startedAt).toDateString() === new Date().toDateString() ? "Today" : new Date(meeting.startedAt).toLocaleDateString([], { month: "short", day: "numeric" });
  const span = meeting.endedAt ? `${at(meeting.startedAt)}–${at(meeting.endedAt)} · ${Math.max(1, Math.round((meeting.endedAt - meeting.startedAt) / 60_000))} min` : at(meeting.startedAt);
  const who = meeting.attendees?.length ? ` · You, ${meeting.attendees.slice(0, 3).join(", ")}` : "";
  return `${day} ${span}${who}`;
}

/** The title: the meeting's, renamed when left. */
function TitleField({ id, saved, editable }: { id: MeetingView["id"]; saved: string; editable: boolean }) {
  const key = useDashboardKey();
  const rename = useMutation(api.meetings.rename);
  const [title, setTitle] = useState(saved);
  const field = useRef<HTMLInputElement>(null);
  const edited = useRef(false);
  // Another screen's rename shows here, unless it is being typed.
  useEffect(() => { if (document.activeElement !== field.current) setTitle(saved); }, [saved]);
  const commit = () => {
    const next = title.trim();
    const was = edited.current;
    edited.current = false;
    if (!was || !next || next === saved) { setTitle(saved); return; }
    void rename({ key, id, title: next }).catch(() => setTitle(saved));
  };
  // Leaving the page with a rename not yet committed (Esc in the title) commits it: blur does not fire on unmount.
  const leaving = useRef(commit);
  leaving.current = commit;
  useEffect(() => () => leaving.current(), []);
  return (
    <input ref={field} value={title} readOnly={!editable} onChange={(event) => { edited.current = true; setTitle(event.target.value); }} onBlur={commit}
      onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
      placeholder="Untitled note" aria-label="Note title" autoComplete="off" spellCheck={false}
      className="block w-full flex-none rounded-lg bg-transparent px-4 pt-1 pb-0.5 text-base font-semibold leading-tight tracking-[-0.01em] outline-none placeholder:text-muted-foreground/75 focus-visible:shadow-[inset_0_-1.5px_0_var(--color-ring)]" />
  );
}

const PAD = "min-h-full w-full flex-1 resize-none bg-transparent text-[15px] leading-[1.65] outline-none placeholder:text-muted-foreground [overflow-wrap:anywhere]";

/** The pad before listening: kept by the pet, the cursor in it when the page opens. */
function Pad({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const box = field.current;
    if (!box) return;
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
  }, []);
  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-auto px-4 pt-1 pb-2">
      <textarea ref={field} value={value} onChange={(event) => onChange(event.target.value)} placeholder="Jot anything…" aria-label="Your notes" spellCheck={false} className={PAD} />
    </section>
  );
}

/** The pad while a meeting exists: its page, saved as the dashboard saves it, and the pad's words carried into it. */
function LivePad({ meetingId, noteId, pad, onPad }: { meetingId: MeetingView["id"]; noteId: NoteView["id"]; pad: string; onPad: (text: string) => void }) {
  const key = useDashboardKey();
  const note = useQuery(api.notes.get, { key, id: noteId });
  if (!note) return <Pad value={pad} onChange={onPad} />;
  return <LiveNotes meetingId={meetingId} note={note} seed={pad} onSeeded={() => onPad("")} />;
}

function LiveNotes({ meetingId, note, seed, onSeeded }: { meetingId: MeetingView["id"]; note: NoteView; seed: string; onSeeded: () => void }) {
  const { controller, state } = useNoteSaves(note);
  const marks = useTypedMarks(meetingId, note.content);
  const field = useRef<HTMLTextAreaElement>(null);
  const edit = (content: string) => { marks.edit(content); controller.edit({ content }); };
  // What was jotted before listening goes in once, the first time the page is here.
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    if (seed.trim()) {
      edit(note.content.trim() ? `${note.content.trimEnd()}\n\n${seed}` : seed);
      onSeeded();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const box = field.current;
    if (!box) return;
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
  }, []);
  // Left (the page closed, the meeting over): what is waiting is saved and its lines' times sent.
  useEffect(() => () => { marks.flush(); void controller.flush(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const content = state.draft?.content ?? note.content;
  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-auto px-4 pt-1 pb-2">
      <textarea ref={field} value={content} onChange={(event) => edit(event.target.value)} onBlur={() => { marks.flush(); void controller.flush(); }}
        placeholder="Jot anything…" aria-label="Your notes" spellCheck={false} className={PAD} />
      {(state.status === "error" || state.status === "conflict") && (
        <p role="alert" className="pt-1 text-xs text-destructive">
          {state.error ?? "These notes changed elsewhere."}{" "}
          {state.status === "conflict" ? <button type="button" className="underline underline-offset-2" onClick={() => controller.keepMine()}>Keep mine</button> : <button type="button" className="underline underline-offset-2" onClick={() => void controller.flush(true)}>Retry</button>}
        </p>
      )}
    </section>
  );
}

/** What was heard: one faded line, which opens upward into the last lines of the call. */
function Heard({ id }: { id: string | null }) {
  const key = useDashboardKey();
  const lines = useQuery(api.meetings.latestLines, id ? { key, id: id as MeetingView["id"], limit: HEARD_LINES } : "skip");
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const last = lines?.at(-1);
  useEffect(() => { if (open && list.current) list.current.scrollTop = list.current.scrollHeight; }, [open, last?.seq]);
  return (
    <section aria-label="Heard so far" className={cn("flex min-h-0 flex-none flex-col px-2 pb-1", open && "flex-[0_1_46%]")}>
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} title={`${open ? "Hide" : "Show"} what was heard`}
        className="flex h-8 w-full min-w-0 flex-none items-center gap-2 rounded-[9px] px-2 text-left text-[12.5px] text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40">
        {open ? <><b className="flex-none font-semibold">Heard so far</b><span className="flex-1" /></>
          : <><b className="flex-none font-semibold">{last?.name ?? "Listening"}</b><span className="min-w-0 flex-1 truncate opacity-70">{last?.text ?? "…"}</span></>}
        <ChevronUpIcon aria-hidden className={cn("size-3.5 flex-none transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div ref={list} role="log" className="min-h-0 flex-1 overflow-auto px-2 pb-1.5 [scrollbar-width:none]">
          {(lines ?? []).map((line) => (
            <p key={line.seq} className="grid grid-cols-[38px_minmax(0,1fr)] gap-2 py-1 text-[13px] leading-[1.45]">
              <span className={cn("pt-px text-[11.5px] font-semibold", line.mine ? "text-primary" : "text-muted-foreground")}>{line.name}</span>
              <span>{line.text}</span>
            </p>
          ))}
          {!lines?.length && <p className="py-1 text-[13px] text-muted-foreground">Nothing heard yet.</p>}
        </div>
      )}
    </section>
  );
}

/** A small grey meter: it only says it is hearing. */
function Meter() {
  return (
    <span aria-hidden className="inline-flex h-3 flex-none items-center gap-0.5 text-muted-foreground opacity-70">
      {Array.from({ length: 8 }, (_, index) => <i key={index} className="block h-full w-[2.5px] origin-center rounded-sm bg-current motion-safe:animate-[pet-wave_1s_ease-in-out_infinite]" style={{ animationDelay: `${index * 0.09}s` }} />)}
    </span>
  );
}

function Document({ children }: { children: ReactNode }) {
  return <div className="min-h-0 flex-1 overflow-auto px-4 pt-0.5 pb-4 [scrollbar-width:none]">{children}</div>;
}

function Skeleton() {
  return (
    <div role="status" aria-label="Writing up your notes">
      <Heading>Summary</Heading>
      {["96%", "88%", "62%"].map((width) => <div key={width} className="my-[9px] h-2.5 rounded-[5px] bg-muted motion-safe:animate-pulse" style={{ width }} />)}
    </div>
  );
}

const Heading = ({ children, first }: { children: ReactNode; first?: boolean }) => (
  <h4 className={cn("mb-1 text-[11px] font-semibold tracking-[.05em] text-muted-foreground uppercase", !first && "mt-3.5")}>{children}</h4>
);

function YourNotes({ text }: { text: string }) {
  if (!text.trim()) return null;
  return <><Heading>Your notes</Heading><p className="text-sm leading-[1.6] whitespace-pre-wrap">{text.trim()}</p></>;
}

function Retry({ id }: { id: MeetingView["id"] }) {
  const key = useDashboardKey();
  const regenerate = useMutation(api.meetings.regenerate);
  const [problem, setProblem] = useState("");
  return (
    <div className="mt-2 flex items-center gap-2">
      <Button size="sm" variant="outline" onClick={() => void regenerate({ key, id }).then(() => setProblem(""), (cause: unknown) => setProblem(errorText(cause)))}>Try again</Button>
      {problem && <span role="alert" className="text-xs text-destructive">{problem}</span>}
    </div>
  );
}

function CopyNotes({ meeting }: { meeting: MeetingView }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <PetTip side="bottom" label={copied ? "Copied" : "Copy the notes"}>
      <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Copy the notes"
        onClick={() => void copyText([meeting.title, meeting.summary.trim(), meeting.thoughts.trim()].filter(Boolean).join("\n\n")).then(() => setCopied(true), () => {})}>
        <CopyIcon aria-hidden />
      </Button>
    </PetTip>
  );
}

/** The write-up's "Next steps" section is shown from the meeting's own list below, so it is not shown twice. */
const withoutSummaryHeading = (summary: string) => summary.replace(/^\s*#{1,4}\s*summary\s*\n+/i, "");
const withoutNextSteps = (summary: string) => summary.replace(/^#{1,4}\s*(next steps|action items)\b[\s\S]*?(?=^#{1,4}\s|$(?![\r\n]))/gim, "").trim();

/** Most lines of the transcript drawn at once: the pet is mounted for days, and the dashboard has the whole call. */
const SAID_LINES = 200;

function WrittenUp({ meeting, onOpenApp }: { meeting: MeetingView; onOpenApp: (path: string) => void }) {
  const summary = withoutSummaryHeading(meeting.actions.length ? withoutNextSteps(meeting.summary) : meeting.summary.trim()).trim();
  const added = meeting.actions.some((action) => action.added);
  const [said, setSaid] = useState(false);
  return (
    <Document>
      {summary && <><Heading first>Summary</Heading><div className="[&_.prose-chat]:text-sm [&_.prose-chat]:leading-[1.6]"><Markdown text={summary} /></div></>}
      {meeting.actions.length > 0 && (
        <>
          <Heading first={!summary}>Next steps</Heading>
          {meeting.actions.map((action, index) => (
            <div key={index} className={cn("flex items-start gap-2.5 py-[7px]", index > 0 && "border-t")}>
              <div className="min-w-0 flex-1">
                <p className="text-sm leading-[1.35] font-medium">{action.text}</p>
                <p className="mt-px text-[12.5px] text-muted-foreground">{action.owner ?? "No owner named"}{action.at !== undefined ? ` · ${clockOf(action.at)}` : ""}</p>
              </div>
              {action.added && <span className="mt-px inline-flex flex-none items-center gap-1 rounded-full bg-brand-soft px-2 py-px text-[11.5px] font-medium text-primary">To-dos</span>}
            </div>
          ))}
        </>
      )}
      <YourNotes text={meeting.thoughts} />
      <details className="mt-3.5 border-t pt-2" open={said} onToggle={(event) => setSaid(event.currentTarget.open)}>
        <summary className="flex h-7 cursor-pointer list-none items-center gap-1 text-[13px] font-medium text-muted-foreground [&::-webkit-details-marker]:hidden">
          <ChevronRightIcon aria-hidden className={cn("size-3.5 transition-transform", said && "rotate-90")} />What was said
        </summary>
        {said && <Said id={meeting.id} onOpenApp={onOpenApp} />}
      </details>
      <p className="mt-3 text-xs text-muted-foreground">
        {added ? "Your next steps were added to To-dos. " : ""}Earlier notes are in{" "}
        <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => onOpenApp(`/meetings/${meeting.id}`)}>Perry ↗</button>
      </p>
    </Document>
  );
}

function Said({ id, onOpenApp }: { id: MeetingView["id"]; onOpenApp: (path: string) => void }) {
  const key = useDashboardKey();
  const lines = useQuery(api.meetings.transcript, { key, id });
  if (!lines) return <div className="my-2 h-2.5 w-3/4 rounded-[5px] bg-muted motion-safe:animate-pulse" role="status" aria-label="Loading" />;
  if (!lines.length) return <p className="py-1 text-[13px] text-muted-foreground">Nothing was heard.</p>;
  return (
    <>
      {lines.slice(0, SAID_LINES).map((line) => (
        <p key={line.seq} className="grid grid-cols-[44px_minmax(0,1fr)] gap-2 py-1 text-[13px] leading-[1.45]">
          <span className="text-[11.5px] font-semibold text-muted-foreground">{line.name ?? (line.source === "you" ? "You" : "Them")}<br /><span className="font-normal nums">{clockOf(line.startMs)}</span></span>
          <span>{line.text}</span>
        </p>
      ))}
      {lines.length > SAID_LINES && <button type="button" className="py-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => onOpenApp(`/meetings/${id}`)}>The rest is in Perry ↗</button>}
    </>
  );
}
