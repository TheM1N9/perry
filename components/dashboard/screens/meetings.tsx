"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowUpIcon, CheckIcon, ChevronDownIcon, CopyIcon, FileTextIcon, MailIcon, MessageSquareIcon, MicIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, RefreshCwIcon, SearchIcon, SquareIcon, TextQuoteIcon, Trash2Icon, TriangleAlertIcon, VideoIcon, XIcon } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, MouseEvent } from "react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { useAction, useConvex, useMutation, usePaginatedQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { chatRequestId, clockOf, emailsOf, heardLines, linkTimes, mailtoHref, templateChoices, transcriptText, withMeetingBrief, withoutMeetingBrief } from "@/convex/lib/meetings";
import type { MeetingSummary, MeetingView, SpeakerView } from "@/convex/meetings";
import type { NoteView } from "@/convex/notes";
import { noteHref } from "@/convex/lib/notes";
import { useSession } from "@/lib/session";
import { copyText, errorText, tickText, useNow } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Markdown } from "../chat/markdown";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NoteEditor } from "@/components/notes/editor";
import { inspectMarkdown } from "@/components/notes/markdown";
import { ActionButton, EmptyState, List, ListSkeleton, Page, RelativeTime, StatusBadge, TopBar, attempt } from "../common";
import { useNoteSaves } from "./notes";
import { removeWithUndo, useRemoving } from "../undo-remove";
import { useChatDeadline } from "../chat/render-isolation";

const isLive = (meeting: MeetingSummary) => meeting.endedAt === undefined && (meeting.status === "asked" || meeting.status === "listening");
const timeOf = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
/** "32 min", "1 h 5 min": how long a finished call ran. */
function lengthOf(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}
/** Today, Yesterday, then the date: the day headings of the list. */
function dayOf(at: number, now: number) {
  const day = new Date(at).setHours(0, 0, 0, 0);
  const today = new Date(now).setHours(0, 0, 0, 0);
  if (day === today) return "Today";
  if (day === new Date(today).setDate(new Date(today).getDate() - 1)) return "Yesterday";
  const date = new Date(at);
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) });
}
/** Nothing to copy yet: said as news, not as a failure. */
const NO_SPEECH = "No speech transcribed yet.";
/** Only what isn't simply done: a finished meeting says nothing about itself. */
const statusOf = { asked: "Waiting for your computer", listening: "Recording", writing: "Writing notes…", done: null, failed: "Needs attention" } as const;

/** The templates to choose from, the owner's with the built-in ones; the built-in ones alone until they arrive. */
function TemplateOptions() {
  const { dashboardKey: key } = useSession();
  const choices = useQuery(api.meetings.templates, { key }) ?? templateChoices();
  return choices.map((item) => <option key={item.id} value={item.id}>{item.label}</option>);
}

/** The dashboard's Take notes: asks this person's computer to listen, then opens the meeting. */
function useTakeNotes() {
  const { dashboardKey: key } = useSession();
  const ask = useMutation(api.meetings.ask);
  const router = useRouter();
  return async (eventId?: string) => {
    const result = await ask(eventId ? { key, eventId } : { key });
    if ("error" in result) throw new Error(result.error);
    router.push(`/meetings/${result.id}`);
  };
}

export function Meetings() {
  const { dashboardKey: key } = useSession();
  const listed = useQuery(api.meetings.list, { key });
  // A meeting deleted with Undo (undo-remove.ts) leaves the list at once.
  const removing = useRemoving();
  const meetings = useMemo(() => listed?.filter((meeting) => !removing.has(meeting.id)), [listed, removing]);
  const takeNotes = useTakeNotes();
  const now = useNow(60_000);
  const [search, setSearch] = useState("");
  const searched = useSettled(search.trim());
  const searching = searched.length >= 2;
  const [view, setView] = useState<"meetings" | "commitments">("meetings");
  const live = meetings?.find(isLive);
  const past = useMemo(() => {
    const days: Array<{ day: string; meetings: MeetingSummary[] }> = [];
    for (const meeting of meetings ?? []) {
      if (meeting === live) continue;
      const day = dayOf(meeting.startedAt, now);
      if (days.at(-1)?.day === day) days.at(-1)!.meetings.push(meeting);
      else days.push({ day, meetings: [meeting] });
    }
    return days;
  }, [meetings, live, now]);
  return <Page title="Meetings" description="Your calls, written down."
    actions={<>
      <Button variant="outline" aria-pressed={view === "commitments"} onClick={() => setView(view === "commitments" ? "meetings" : "commitments")}>Commitments</Button>
      {!live && <ActionButton action={() => takeNotes()}><MicIcon />Take notes</ActionButton>}
    </>}>
    {live && <LiveMeeting meeting={live} />}
    {view === "commitments" ? <Commitments removing={removing} /> : <>
    <div className="relative mb-8">
      <SearchIcon aria-hidden className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
      <Input type="search" aria-label="Search meetings" placeholder="Search titles, notes and what was said" value={search} onChange={(event) => setSearch(event.target.value)} className="pl-9 text-base sm:text-sm" />
    </div>
    {searching ? <SearchResults key={searched} q={searched} removing={removing} /> : <>
    <ComingUp />
    {meetings === undefined ? <ListSkeleton rows={4} /> : meetings.length === 0 ? <EmptyState mascot title="Your next call, written down">
      Choose Take notes when your call begins. Perry hears your microphone and the computer’s sound, then writes up the decisions and next steps. Only text is saved.
    </EmptyState> : past.map(({ day, meetings: rows }) => <section key={day} aria-label={day} className="mt-8 first:mt-0">
      <h2 className="text-xs font-medium text-muted-foreground">{day}</h2>
      <List label={day}>{rows.map((meeting) => <MeetingRow key={meeting.id} meeting={meeting} />)}</List>
    </section>)}
    </>}
    </>}
  </Page>;
}

/** A value once it has stopped changing for a moment: what is typed in a search box, asked for when the typing pauses. */
function useSettled(value: string, delay = 250) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

const RESULTS_PER_PAGE = 20;

/**
 * Everything taken on in your meetings, in one list: what was promised, by whom (only when the call named them), and the
 * words it stands on, with a link to that moment. Yours can become a to-do; a to-do that is ticked marks it done.
 */
function Commitments({ removing }: { removing: ReadonlySet<string> }) {
  const { dashboardKey: key } = useSession();
  const [limit, setLimit] = useState(50);
  const found = useQuery(api.meetings.commitments, { key, limit });
  const add = useMutation(api.meetings.addAction);
  const last = useRef(found);
  useEffect(() => { if (found) last.current = found; }, [found]);
  const shown = found ?? last.current;
  if (!shown) return <ListSkeleton rows={4} />;
  const items = shown.items.filter((item) => !removing.has(item.meeting));
  if (!items.length) return <EmptyState title="No promises yet">Action items from your meeting notes collect here, with who took them on and what was said.</EmptyState>;
  const mine = items.filter((item) => item.owner?.toLowerCase() === "you");
  const groups = [
    { title: "Yours", rows: mine },
    { title: "Others", rows: items.filter((item) => item.owner && item.owner.toLowerCase() !== "you") },
    { title: "No owner named", rows: items.filter((item) => !item.owner) },
  ].filter((group) => group.rows.length);
  return <div className="grid gap-8">
    {groups.map((group) => <section key={group.title} aria-label={group.title}>
      <h2 className="mb-1 text-xs font-medium text-muted-foreground">{group.title}</h2>
      <List label={group.title}>{group.rows.map((item) => <li key={`${item.meeting}-${item.index}`} className="py-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className={cn("font-medium", item.todo?.done && "text-muted-foreground line-through")}>{item.owner && group.title === "Others" ? <span>{item.owner}: </span> : null}{item.text}</p>
            {item.quote && <p className="mt-0.5 text-sm text-muted-foreground">“{item.quote}”</p>}
            <p className="mt-0.5 text-xs text-muted-foreground">
              <Link href={item.at !== undefined ? `/meetings/${item.meeting}?t=${item.at}` : `/meetings/${item.meeting}`} className="underline-offset-2 hover:underline">{item.title}</Link>
              {" · "}{new Date(item.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}{item.at !== undefined ? ` · ${clockOf(item.at)}` : ""}
            </p>
          </div>
          {group.title === "Yours" && (item.added ? <StatusBadge>{item.todo ? (item.todo.done ? "Done" : "On your to-dos") : "To-do removed"}</StatusBadge>
            : <ActionButton size="sm" variant="outline" action={() => add({ key, id: item.meeting, index: item.index })}>Add to to-dos</ActionButton>)}
        </div>
      </li>)}</List>
    </section>)}
    {shown.more && limit < 200 && <Button size="sm" variant="ghost" className="justify-self-start text-muted-foreground" onClick={() => setLimit((count) => Math.min(200, count + 50))}>Show more</Button>}
  </div>;
}

/** Meetings matching a search, with where: in the title, in the notes, and at what moment in the call. */
function SearchResults({ q, removing }: { q: string; removing: ReadonlySet<string> }) {
  const { dashboardKey: key } = useSession();
  const [limit, setLimit] = useState(RESULTS_PER_PAGE);
  const found = useQuery(api.meetings.search, { key, q, limit });
  // "Show more" asks again with a larger limit; what was shown stays until the answer comes.
  const last = useRef(found);
  useEffect(() => { if (found) last.current = found; }, [found]);
  const shown = found ?? last.current;
  const results = shown?.results.filter((meeting) => !removing.has(meeting.id));
  if (!results) return <ListSkeleton rows={3} />;
  if (!results.length) return <EmptyState title="Nothing found">No meeting has “{q}” in its title, notes or transcript.</EmptyState>;
  return <section aria-label="Search results">
    <p role="status" className="mb-1 text-xs text-muted-foreground">{results.length === 1 ? "1 meeting" : `${results.length}${shown?.more ? "+" : ""} meetings`}</p>
    <List label="Search results">{results.map((meeting) => <li key={meeting.id} className="py-4">
      <div className="flex items-baseline gap-3">
        <Link href={`/meetings/${meeting.id}`} className="min-w-0 truncate font-medium underline-offset-2 hover:underline"><Marked text={meeting.title} q={q} /></Link>
        <time dateTime={new Date(meeting.startedAt).toISOString()} className="shrink-0 text-xs tabular-nums text-muted-foreground">{new Date(meeting.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })} · {timeOf(meeting.startedAt)}</time>
      </div>
      {meeting.note && <p className="mt-1 text-sm text-muted-foreground"><Marked text={meeting.note} q={q} /></p>}
      {meeting.said.length > 0 && <ul className="mt-1.5 space-y-0.5">{meeting.said.map((said, index) => <li key={`${said.startMs}-${index}`}>
        <Link href={`/meetings/${meeting.id}?t=${said.startMs}`} className="-mx-2 flex items-baseline gap-3 rounded-md px-2 py-1 text-sm hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none">
          <span className="w-12 shrink-0 text-xs tabular-nums text-muted-foreground">{clockOf(said.startMs)}</span>
          <span className="min-w-0"><span className="text-xs font-medium text-muted-foreground">{said.source === "you" ? "You" : "Others"}: </span><Marked text={said.snippet} q={q} /></span>
        </Link>
      </li>)}</ul>}
      {meeting.moreSaid > 0 && <p className="mt-1 text-xs text-muted-foreground">{meeting.moreSaid} more in the transcript</p>}
    </li>)}</List>
    {shown?.more && <Button size="sm" variant="ghost" className="mt-2 text-muted-foreground" onClick={() => setLimit((count) => count + RESULTS_PER_PAGE)}>Show more</Button>}
  </section>;
}

/** Text with each word searched for marked. */
function Marked({ text, q }: { text: string; q: string }) {
  const words = q.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return <>{text}</>;
  return <>{text.split(new RegExp(`(${words.join("|")})`, "iu")).map((part, index) => index % 2 ? <mark key={index} className="rounded-sm bg-warning/25 text-foreground">{part}</mark> : part)}</>;
}

function MeetingRow({ meeting }: { meeting: MeetingSummary }) {
  const status = statusOf[meeting.status];
  return <li className="group relative flex items-baseline gap-4 py-3">
    <time dateTime={new Date(meeting.startedAt).toISOString()} className="w-16 shrink-0 text-xs tabular-nums text-muted-foreground">{timeOf(meeting.startedAt)}</time>
    <div className="min-w-0 flex-1">
      {/* The whole row opens it; the link's box is stretched over the row. */}
      <Link href={`/meetings/${meeting.id}`} className="font-medium underline-offset-2 outline-none after:absolute after:inset-0 after:rounded-md group-hover:underline focus-visible:after:ring-2 focus-visible:after:ring-ring">{meeting.title}</Link>
      {meeting.preview && <p className="mt-0.5 truncate text-sm text-muted-foreground">{meeting.preview}</p>}
    </div>
    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
      {status ? <StatusBadge tone={meeting.status === "failed" ? "warning" : undefined}>{status}</StatusBadge>
        : meeting.endedAt !== undefined ? lengthOf(meeting.endedAt - meeting.startedAt) : null}
    </span>
  </li>;
}

/** What to know before a calendar meeting: what it is about, what was decided last time with the same people, and what is still open from then. */
function EventBrief({ eventId }: { eventId: string }) {
  const { dashboardKey: key } = useSession();
  const brief = useQuery(api.meetings.brief, { key, eventId });
  if (brief === undefined) return <Skeleton className="mt-3 h-20 w-full rounded-xl" />;
  if (brief === null) return null;
  const empty = !brief.agenda && !brief.before.length && !brief.open.length;
  return <section aria-label="Brief" className="mt-3 rounded-xl border bg-card p-3.5 text-sm">
    {empty && <p className="text-muted-foreground">Nothing from earlier meetings with these people.</p>}
    {brief.agenda && <div><h3 className="text-xs font-medium text-muted-foreground">About</h3><p className="mt-0.5">{brief.agenda}</p></div>}
    {brief.before.length > 0 && <div className="mt-3 first:mt-0"><h3 className="text-xs font-medium text-muted-foreground">Last time</h3>
      <ul className="mt-0.5 grid gap-1.5">{brief.before.map((meeting) => <li key={meeting.id}>
        <Link href={`/meetings/${meeting.id}`} className="font-medium underline-offset-2 hover:underline">{meeting.title}</Link>
        <span className="text-xs text-muted-foreground"> · {new Date(meeting.startedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
        {meeting.decisions.length > 0 && <ul className="mt-0.5 list-disc pl-5 text-muted-foreground">{meeting.decisions.map((line, index) => <li key={index}>{line}</li>)}</ul>}
      </li>)}</ul></div>}
    {brief.open.length > 0 && <div className="mt-3 first:mt-0"><h3 className="text-xs font-medium text-muted-foreground">Still open</h3>
      <ul className="mt-0.5 list-disc pl-5">{brief.open.map((item, index) => <li key={index}>{item.owner ? <span className="font-medium">{item.owner}: </span> : null}{item.text}</li>)}</ul></div>}
  </section>;
}

/** The call being recorded now, above everything: how long, and the two things to do with it. */
function LiveMeeting({ meeting }: { meeting: MeetingSummary & { stopAsked?: true } }) {
  const { dashboardKey: key } = useSession();
  const stop = useMutation(api.meetings.stop);
  const listening = meeting.status === "listening";
  return <section aria-label="Recording now" className="mb-10 flex items-center gap-3 rounded-xl border bg-card px-4 py-3">
    <span aria-hidden className={cn("size-2 shrink-0 rounded-full", listening ? "bg-destructive" : "bg-muted-foreground")} />
    <div className="min-w-0 flex-1">
      <p className="truncate font-medium">{meeting.title}</p>
      <p className="text-xs text-muted-foreground">{listening ? "Recording" : statusOf.asked} · <span className="tabular-nums" ref={tickText((now) => clockOf(now - meeting.startedAt))} /></p>
    </div>
    <Button size="sm" variant="outline" render={<Link href={`/meetings/${meeting.id}`} />}>Open</Button>
    {listening && <ActionButton size="sm" variant="destructive" disabled={meeting.stopAsked} action={() => stop({ key, id: meeting.id })}><SquareIcon className="fill-current" />{meeting.stopAsked ? "Stopping…" : "Stop"}</ActionButton>}
  </section>;
}

/** When a calendar meeting is: "In 12 min", "Now", or its time and day. */
function whenOf(startsAt: number, now: number) {
  if (startsAt <= now) return "Now";
  const minutes = Math.ceil((startsAt - now) / 60_000);
  if (minutes < 60) return `In ${minutes} min`;
  return dayOf(startsAt, now) === "Today" ? timeOf(startsAt) : `${new Date(startsAt).toLocaleDateString(undefined, { weekday: "short" })} ${timeOf(startsAt)}`;
}

function ComingUp() {
  const { dashboardKey: key } = useSession();
  const data = useQuery(api.meetings.recommendations, { key });
  const refresh = useAction(api.meetings.refreshCalendar);
  const takeNotes = useTakeNotes();
  const now = useNow(30_000);
  const [all, setAll] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [briefOf, setBriefOf] = useState<string | null>(null);
  if (!data) return <section aria-label="Coming up" className="mb-10"><Skeleton className="h-24 w-full rounded-xl" /></section>;
  const events = data.events.filter((event) => event.endsAt > now);
  const sources = data.calendar?.sources ?? [];
  const shown = all ? events : events.slice(0, 3);
  const names = sources.map((source) => source === "googlecalendar" ? "Google Calendar" : "Outlook").join(" and ");
  const refreshNow = async () => {
    setRefreshing(true);
    await attempt(() => refresh({ key }));
    setRefreshing(false);
  };
  return <section aria-label="Coming up" className="mb-10">
    <h2 className="mb-3 text-xs font-medium text-muted-foreground">Coming up</h2>
    {events.length > 0 ? <ul className="grid gap-3 sm:grid-cols-3">{shown.map((event) => <li key={event.eventId} className="flex min-w-0 flex-col rounded-xl border bg-card p-3.5">
      <p className={cn("text-xs tabular-nums", event.startsAt <= now ? "font-medium text-primary" : "text-muted-foreground")}>
        <time dateTime={new Date(event.startsAt).toISOString()} title={new Date(event.startsAt).toLocaleString()}>{whenOf(event.startsAt, now)}</time>
      </p>
      <p className="mt-1 truncate font-medium" title={event.title}>{event.title}</p>
      <p className="truncate text-xs text-muted-foreground">{event.attendees?.length ? event.attendees.slice(0, 3).join(", ") : " "}</p>
      <div className="mt-3 flex gap-2">
        <ActionButton size="sm" variant="outline" action={() => takeNotes(event.eventId)}>Take notes</ActionButton>
        <Button size="sm" variant="ghost" aria-expanded={briefOf === event.eventId} onClick={() => setBriefOf(briefOf === event.eventId ? null : event.eventId)}>Brief</Button>
        {event.joinUrl && <Button size="sm" variant="ghost" render={<a href={event.joinUrl} target="_blank" rel="noopener noreferrer" />}><VideoIcon />Join</Button>}
      </div>
    </li>)}</ul> : sources.length > 0 ? <p className="text-sm">No meetings in the next 24 hours.</p> : null}
    {briefOf && events.some((event) => event.eventId === briefOf) && <EventBrief key={briefOf} eventId={briefOf} />}
    {events.length > 3 && <Button size="xs" variant="ghost" className="mt-2 text-muted-foreground" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${events.length - 3} more`}</Button>}
    {data.calendar?.error && <p role="status" className="mt-3 text-sm text-destructive">{data.calendar.error}</p>}
    <p className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
      {sources.length > 0 ? <>{names}{data.calendar && <> · checked <RelativeTime at={data.calendar.at} /></>}</>
        : <>Connect Google Calendar or Outlook to see what’s coming up. <Link href="/apps/connectors" className="font-medium text-foreground underline-offset-2 hover:underline">Connect calendars</Link></>}
      <span aria-hidden>·</span>
      <button type="button" disabled={refreshing} onClick={() => void refreshNow()} className="inline-flex items-center gap-1 rounded-sm underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
        {refreshing ? <Spinner className="size-3" /> : <RefreshCwIcon className="size-3" aria-hidden />}Refresh
      </button>
      {!data.enabled && <><span aria-hidden>·</span><span>Desktop heads-ups are off in <Link href="/settings/desktop-pet" className="underline-offset-2 hover:text-foreground hover:underline">Settings</Link></span></>}
    </p>
  </section>;
}

export function MeetingScreen() {
  const { dashboardKey: key } = useSession();
  const { id } = useParams<{ id: string }>()!;
  const meeting = useQuery(api.meetings.get, { key, id });
  if (meeting === undefined) return <Page title="Meeting"><ListSkeleton rows={4} /></Page>;
  if (!meeting) return <Page title="Meeting"><EmptyState title="This meeting isn’t here" action={<Button render={<Link href="/meetings" />}>Meetings</Button>}>It may have been deleted, or no computer answered the listening request. Check that the Perry desktop app is open.</EmptyState></Page>;
  return <MeetingDetail key={meeting.id} meeting={meeting} />;
}

function MeetingDetail({ meeting }: { meeting: MeetingView }) {
  const { dashboardKey: key } = useSession();
  const router = useRouter();
  const convex = useConvex();
  const note = useQuery(api.notes.get, meeting.noteId ? { key, id: meeting.noteId } : "skip");
  const stop = useMutation(api.meetings.stop);
  const rename = useMutation(api.meetings.rename);
  const add = useMutation(api.meetings.addAction);
  const createChat = useMutation(api.dashboard.createChat);
  const sendChat = useMutation(api.dashboard.sendChat);
  const [title, setTitle] = useState(meeting.title);
  const [transcript, setTranscript] = useState(false);
  // Where in the transcript to send the reader: an action item's time, a search result's link (?t=) or a time cited in the chat; `n` makes the same time again a new request.
  const [jump, setJump] = useState<{ at: number; n: number }>();
  const [rewriting, setRewriting] = useState(false);
  const [following, setFollowing] = useState(false);
  // The first request for a draft was refused: the dialog says so and offers it again, rather than waiting for one.
  const [askFailed, setAskFailed] = useState(false);
  const draft = useMutation(api.meetings.draftFollowUp);
  const titleBox = useRef<HTMLInputElement>(null);
  // Set by the menu's Rename, read when the menu hands back the focus.
  const renameAsked = useRef(false);
  // Whether the title was typed in since it was last saved or reset: an untouched one takes another tab's rename, not sends its own.
  const titleEdited = useRef(false);

  // Another tab's rename shows here, unless the title is being typed.
  useEffect(() => { if (document.activeElement !== titleBox.current) setTitle(meeting.title); }, [meeting.title]);
  useEffect(() => { document.title = `${meeting.title} · Perry`; }, [meeting.title]);
  const live = meeting.status === "listening" || meeting.status === "asked";
  const writing = meeting.status === "writing";
  useEffect(() => {
    const at = new URLSearchParams(window.location.search).get("t");
    const ms = at === null ? NaN : Number(at);
    if (Number.isFinite(ms) && ms >= 0) { setTranscript(true); setJump({ at: ms, n: 1 }); }
  }, []);
  useChatDeadline([writing && meeting.writingSince !== undefined ? meeting.writingSince + 5 * 60_000 + 1 : undefined]);
  // Five minutes on is longer than a write-up takes: then it is waiting for an engine, and says so.
  const waiting = meeting.writingSince !== undefined && Date.now() - meeting.writingSince > 5 * 60_000;
  const commitTitle = () => {
    const next = title.trim();
    const edited = titleEdited.current;
    titleEdited.current = false;
    if (!edited || !next || next === meeting.title) { setTitle(meeting.title); return; }
    void rename({ key, id: meeting.id, title: next }).catch((error) => { setTitle(meeting.title); toast.error(errorText(error)); });
  };
  const copyTranscript = async () => {
    const text = convex.query(api.meetings.transcript, { key, id: meeting.id }).then((segments) => {
      if (!segments.length) throw new Error(NO_SPEECH);
      return transcriptText(segments);
    });
    // Safari lets a click copy only while it lasts: the write starts now, and the text follows when it arrives.
    if (window.isSecureContext && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((value) => new Blob([value], { type: "text/plain" })) })]);
      } catch (error) {
        await text; // The transcript's own problem, when it had one, says more than the clipboard's.
        throw error;
      }
    } else await copyText(await text);
    toast.success("Transcript copied.");
  };
  const showAt = (at: number) => { setJump((last) => ({ at, n: (last?.n ?? 0) + 1 })); setTranscript(true); };
  const requestDraft = async () => {
    setAskFailed(false);
    if (!await attempt(() => draft({ key, id: meeting.id }))) setAskFailed(true);
  };
  const openFollowUp = () => {
    setFollowing(true);
    if (!meeting.followUp) void requestDraft();
  };
  const askPerry = async () => {
    const chat = await createChat({ key });
    await sendChat({ key, id: chat, text: `Let's review meeting ${meeting.id}. Read its transcript and notes first, then help me with my questions.` });
    router.push(`/chat/${chat}`);
  };

  return <>
    <TopBar actions={<>
      <Button size="sm" variant="ghost" aria-pressed={transcript} className={cn(transcript && "bg-muted")} onClick={() => { setTranscript(!transcript); setJump(undefined); }}><TextQuoteIcon />Transcript</Button>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Meeting options" />}><MoreHorizontalIcon /></DropdownMenuTrigger>
        {/* Rename hands the focus to the title once the menu has closed, so the menu doesn't take it back. */}
        <DropdownMenuContent align="end" className="w-56" finalFocus={() => {
          if (!renameAsked.current) return true;
          renameAsked.current = false;
          requestAnimationFrame(() => titleBox.current?.select());
          return titleBox.current;
        }}>
          <DropdownMenuItem onClick={() => { renameAsked.current = true; }}><PencilIcon />Rename</DropdownMenuItem>
          <DropdownMenuItem disabled={live || writing} onClick={() => setRewriting(true)}><RefreshCwIcon />{meeting.status === "failed" ? "Retry write-up…" : "Write up again…"}</DropdownMenuItem>
          <DropdownMenuItem disabled={meeting.status !== "done"} onClick={openFollowUp}><MailIcon />Draft follow-up…</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void attempt(askPerry)}><MessageSquareIcon />Ask Perry</DropdownMenuItem>
          {note && <DropdownMenuItem render={<Link href={noteHref(note.id)} />}><FileTextIcon />Edit in Brain</DropdownMenuItem>}
          <DropdownMenuItem onClick={() => void copyTranscript().catch((error) => error instanceof Error && error.message === NO_SPEECH ? toast.info(NO_SPEECH) : toast.error(errorText(error)))}><CopyIcon />Copy transcript</DropdownMenuItem>
          <DropdownMenuSeparator />
          {/* Deleted with Undo (undo-remove.ts): the transcript and its notes page go once the Undo runs out. */}
          <DropdownMenuItem variant="destructive" onClick={() => {
            router.push("/meetings");
            removeWithUndo(convex, { id: meeting.id, path: "meetings:remove", args: { key, id: meeting.id }, message: `Deleted “${meeting.title}”. To-dos you added stay.`, onUndo: () => router.push(`/meetings/${meeting.id}`) });
          }}><Trash2Icon />Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>}>
      <Link href="/meetings" className="text-muted-foreground hover:text-foreground">Meetings</Link>
      <span className="text-muted-foreground/60" aria-hidden>/</span>
      <span className="truncate">{meeting.title}</span>
    </TopBar>
    <div className="flex flex-1 items-start">
      <main id="content" tabIndex={-1} className="min-w-0 flex-1 outline-none">
        {live && <LiveBar meeting={meeting} onStop={() => stop({ key, id: meeting.id })} />}
        <div className="mx-auto w-full max-w-3xl px-4 pb-24 pt-4 sm:px-8 sm:pt-8">
          {/* The page's heading for screen readers: the title is edited in the box below. */}
          <h1 className="sr-only">{meeting.title}</h1>
          <input ref={titleBox} aria-label="Meeting title" value={title} maxLength={160}
            className="-mx-1 w-[calc(100%+0.5rem)] rounded-md bg-transparent px-1 text-2xl font-semibold tracking-[-0.02em] outline-none hover:bg-muted/50 focus-visible:bg-transparent"
            onChange={(event) => { titleEdited.current = true; setTitle(event.target.value); }} onBlur={commitTitle}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") { titleEdited.current = false; setTitle(meeting.title); requestAnimationFrame(() => titleBox.current?.blur()); }
            }} />
          <p className="mt-1.5 mb-6 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <time dateTime={new Date(meeting.startedAt).toISOString()}>{new Date(meeting.startedAt).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>
            {meeting.endedAt !== undefined && <><span aria-hidden>·</span><span className="tabular-nums">{lengthOf(meeting.endedAt - meeting.startedAt)}</span></>}
            {meeting.status === "failed" && <StatusBadge tone="warning">Needs attention</StatusBadge>}
          </p>
          <Warnings meeting={meeting} />
          {live ? <section aria-label="Your notes">
            {note ? <MeetingNotes key={note.id} meetingId={meeting.id} note={note} focus /> : <p className="py-8 text-sm text-muted-foreground">Your notes page opens here once your computer starts listening. Keep the Perry desktop app open.</p>}
            <p className="mt-4 text-xs text-muted-foreground">Perry includes these in the summary and next steps when the call ends.</p>
          </section> : <>
            {writing ? <div role="status" className="flex items-start gap-3 rounded-xl border bg-card px-4 py-4">
              <Spinner className="mt-0.5" />
              <p className="text-sm text-pretty">{waiting ? "This is taking longer than usual. Perry needs a connected engine to write it, and will finish as soon as one is free." : "Writing your notes. Usually under a minute."}</p>
            </div> : meeting.summary ? <Markdown text={meeting.summary} /> : <EmptyState title="No summary yet" action={<Button size="sm" variant="outline" onClick={() => setRewriting(true)}>{meeting.status === "failed" ? "Retry write-up" : "Write up again"}</Button>}>Your transcript is still here. Try writing up the meeting again.</EmptyState>}
            {meeting.actions.length > 0 && <section aria-label="Action items" className="mt-10">
              <h2 className="mb-1 text-md font-semibold tracking-[-0.01em]">Action items</h2>
              <List label="Action items">{meeting.actions.map((action, index) => <li key={index} className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className="leading-relaxed">{action.text}</p>
                  {action.owner && <p className="mt-0.5 text-xs text-muted-foreground">{action.owner}</p>}
                  {(action.quote || action.at !== undefined) && <p className="mt-1 text-xs text-muted-foreground">
                    {action.quote && <span className="italic">“{action.quote}”</span>}
                    {action.at !== undefined && <button type="button" onClick={() => showAt(action.at!)} aria-label={`Show in the transcript at ${clockOf(action.at)}`}
                      className={cn("rounded-sm tabular-nums underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring", action.quote && "ml-1.5")}>{clockOf(action.at)}</button>}
                  </p>}
                </div>
                <ActionButton variant="ghost" size="sm" disabled={action.added} action={() => add({ key, id: meeting.id, index })}>{action.added ? "Added" : <><PlusIcon />Add to to-dos</>}</ActionButton>
              </li>)}</List>
            </section>}
            {meeting.status === "done" && meeting.summary && <Button variant="outline" size="sm" className="mt-10" onClick={openFollowUp}><MailIcon />{meeting.followUp?.body ? "View follow-up" : "Draft follow-up"}</Button>}
            {meeting.thoughts && <section aria-label="Your notes" className="mt-10">
              <h2 className="mb-2 text-md font-semibold tracking-[-0.01em]">Your notes</h2>
              <Markdown text={meeting.thoughts} />
            </section>}
          </>}
        </div>
        {!live && <MeetingChat meeting={meeting} onMoment={showAt} />}
      </main>
      {transcript && <TranscriptPanel meeting={meeting} jump={jump} onClose={() => { setTranscript(false); setJump(undefined); }} onRewrite={() => setRewriting(true)} />}
    </div>
    <RewriteDialog meeting={meeting} open={rewriting} onOpenChange={setRewriting} />
    <FollowUpDialog meeting={meeting} open={following} failed={askFailed} onDraft={requestDraft} onOpenChange={setFollowing} />
  </>;
}
/** Problems with the recording, one line each, above the notes. */
function Warnings({ meeting }: { meeting: MeetingView }) {
  const lines = [
    meeting.error,
    meeting.droppedMs ? `Transcription fell behind. About ${clockOf(meeting.droppedMs)} of audio is missing.` : undefined,
    ...heardLines(meeting.heard),
  ].filter((line): line is string => Boolean(line));
  if (!lines.length) return null;
  return <div role="status" className="mb-6 space-y-1">{lines.map((line) => <p key={line} className="flex items-start gap-2 text-sm">
    <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />{line}
  </p>)}</div>;
}

/** While the call goes on: how long, how the notes will be written, and Stop. It stays at the top as you write. */
function LiveBar({ meeting, onStop }: { meeting: MeetingView; onStop: () => Promise<unknown> }) {
  const { dashboardKey: key } = useSession();
  const chooseTemplate = useMutation(api.meetings.setTemplate);
  const [template, setTemplate] = useState(meeting.template);
  useEffect(() => setTemplate(meeting.template), [meeting.template]);
  const listening = meeting.status === "listening";
  // The notes' formatting bar sticks just under this bar, however tall it wraps (--note-toolbar-offset, components/notes/editor.tsx).
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = bar.current;
    const holder = element?.parentElement;
    if (!element || !holder) return;
    const measure = new ResizeObserver(() => holder.style.setProperty("--note-toolbar-offset", `${element.offsetHeight}px`));
    measure.observe(element);
    return () => { measure.disconnect(); holder.style.removeProperty("--note-toolbar-offset"); };
  }, []);
  return <div ref={bar} className="sticky top-12 z-10 border-b bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/75">
    <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 sm:px-8">
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", listening ? "bg-destructive" : "bg-muted-foreground")} />
      <span className="text-sm font-medium tabular-nums" ref={tickText((now) => clockOf(now - meeting.startedAt))} />
      {!listening && <span className="text-xs text-muted-foreground">{statusOf.asked}</span>}
      <label className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span className="max-sm:sr-only">Notes will be written as</span>
        <select value={template} onChange={(event) => {
          const next = event.target.value;
          setTemplate(next);
          // Saved at once, for the write-up when the call ends.
          void chooseTemplate({ key, id: meeting.id, template: next }).catch((error) => { setTemplate(meeting.template); toast.error(errorText(error)); });
        }} className="h-7 rounded-md border bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          <TemplateOptions />
        </select>
      </label>
      <span className="flex-1" />
      {listening && <ActionButton size="sm" variant="destructive" disabled={meeting.stopAsked} action={onStop}><SquareIcon className="fill-current" />{meeting.stopAsked ? "Stopping…" : "Stop"}</ActionButton>}
    </div>
  </div>;
}

/** Write up again, in a template of your choice; asks first when the page was edited since. */
function RewriteDialog({ meeting, open, onOpenChange }: { meeting: MeetingView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { dashboardKey: key } = useSession();
  const regenerate = useMutation(api.meetings.regenerate);
  const [template, setTemplate] = useState(meeting.template);
  const [running, setRunning] = useState(false);
  useEffect(() => { if (open) setTemplate(meeting.template); }, [open, meeting.template]);
  const failed = meeting.status === "failed";
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="sm:max-w-sm">
      <DialogHeader>
        <DialogTitle>{failed ? "Retry write-up" : "Write up again"}</DialogTitle>
        <DialogDescription>{meeting.editedSince ? "The new write-up replaces your edited page. Your original call notes and transcript are kept, and previous page versions remain in Brain." : "Perry writes the notes again from the transcript and your notes."}</DialogDescription>
      </DialogHeader>
      <label className="grid gap-1.5 text-sm">
        <span className="text-xs text-muted-foreground">Template</span>
        <select value={template} onChange={(event) => setTemplate(event.target.value)} className="h-9 rounded-md border bg-background px-3 text-base focus-visible:outline-2 focus-visible:outline-ring">
          <TemplateOptions />
        </select>
      </label>
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
        <Button variant={meeting.editedSince ? "destructive" : "default"} disabled={running} onClick={() => {
          setRunning(true);
          void attempt(() => regenerate({ key, id: meeting.id, template })).then((ok) => { setRunning(false); if (ok) onOpenChange(false); });
        }}>{running && <Spinner />}{meeting.editedSince ? "Replace and write up" : failed ? "Retry write-up" : "Write up again"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

/** The most of a meeting's chat a page reads at once. */
const CHAT_PAGE = 30;

/**
 * "Ask about this meeting": an ordinary Perry chat, one for each meeting (its request id says which, so it is found
 * again, and by other tabs), asked with a brief that names the meeting and asks for the times things were said, like
 * [12:03]. Those times are links: they open the transcript at that moment. Perry reads the transcript with the tool
 * every chat has, so nothing about the meeting is copied into the chat. "Open in Chats" goes to the whole thing.
 */
function MeetingChat({ meeting, onMoment }: { meeting: MeetingView; onMoment: (ms: number) => void }) {
  const { dashboardKey: key } = useSession();
  const chatId = useQuery(api.meetings.chat, { key, id: meeting.id });
  const createChat = useMutation(api.dashboard.createChat);
  const renameChat = useMutation(api.dashboard.renameChat);
  const sendChat = useMutation(api.dashboard.sendChat);
  const chat = useQuery(api.dashboard.getChat, chatId ? { key, id: chatId } : "skip");
  const { results, status } = usePaginatedQuery(api.dashboard.getChatMessages, chatId ? { key, id: chatId } : "skip", { initialNumItems: CHAT_PAGE });
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const thread = useRef<HTMLDivElement>(null);
  const messages = useMemo(() => results.filter((message) => (message.role === "user" || message.role === "assistant") && message.text.trim())
    .sort((a, b) => Number(Boolean(a.pending)) - Number(Boolean(b.pending)) || a.createdAt - b.createdAt), [results]);
  const last = messages.at(-1);
  const working = chat?.isRunning === true || sending || (last?.role === "user" && !chat?.lastError);
  const failed = chat && !chat.isRunning && last?.role === "user" ? chat.lastError : undefined;
  useLayoutEffect(() => {
    if (open && thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [open, messages.length, working]);
  const ask = async (event: FormEvent) => {
    event.preventDefault();
    const question = text.trim();
    if (!question || sending) return;
    setSending(true);
    try {
      const id = chatId ?? await createChat({ key, requestId: chatRequestId(meeting.id) });
      if (!chatId) await renameChat({ key, id, title: `About “${meeting.title}”`.slice(0, 100) });
      // The brief goes with the first question only; a chat started but never answered gets it again.
      const fresh = !chatId || (status !== "LoadingFirstPage" && !results.length);
      await sendChat({ key, id, text: fresh ? withMeetingBrief(meeting, question) : question });
      setText("");
      setOpen(true);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSending(false);
    }
  };
  // A time cited in an answer is a link to /meetings/<id>?t=<ms>: here it shows the moment rather than reloading the page.
  const follow = (event: MouseEvent) => {
    // Opening it in a new tab is the link's own business.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest("a");
    if (!link) return;
    const url = new URL(link.href, window.location.href);
    const ms = Number(url.searchParams.get("t"));
    if (url.origin !== window.location.origin || url.pathname !== `/meetings/${meeting.id}` || !url.searchParams.has("t") || !Number.isFinite(ms)) return;
    event.preventDefault();
    onMoment(ms);
  };
  const expanded = open && messages.length > 0;
  return <section aria-label="Ask about this meeting" className="sticky bottom-0 z-10 border-t bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85">
    <div className="mx-auto w-full max-w-3xl px-4 py-2 sm:px-8">
      {expanded && <>
        <div className="flex items-center gap-1 pb-1">
          <h2 className="flex-1 text-xs font-medium text-muted-foreground">Ask about this meeting</h2>
          {chatId && <Button size="xs" variant="ghost" className="text-muted-foreground" nativeButton={false} render={<Link href={`/chat/${chatId}`} />}>Open in Chats</Button>}
          <Button size="icon-xs" variant="ghost" aria-label="Hide the conversation" className="text-muted-foreground" onClick={() => setOpen(false)}><ChevronDownIcon /></Button>
        </div>
        <div ref={thread} tabIndex={0} aria-label="Conversation about this meeting" onClickCapture={follow} className="max-h-[45vh] space-y-4 overflow-y-auto pb-3 pr-1 outline-none">
          {messages.map((message) => message.role === "user"
            ? <p key={message.id} className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl bg-muted px-3 py-1.5 text-sm">{withoutMeetingBrief(message.text)}</p>
            : <div key={message.id} className="text-sm"><Markdown text={linkTimes(message.text, (ms) => `/meetings/${meeting.id}?t=${ms}`)} /></div>)}
          {working && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner className="size-3.5" />Perry is reading the meeting…</p>}
          {failed && <p role="alert" className="text-sm text-destructive">{failed}</p>}
        </div>
      </>}
      <form onSubmit={(event) => void ask(event)} className="flex items-center gap-2">
        <Input aria-label="Ask about this meeting" placeholder="Ask about this meeting…" value={text} maxLength={2000} onChange={(event) => setText(event.target.value)}
          onFocus={() => { if (messages.length) setOpen(true); }} className="text-base sm:text-sm" />
        <Button type="submit" size="icon" aria-label="Ask" disabled={!text.trim() || sending}>{sending ? <Spinner /> : <ArrowUpIcon />}</Button>
      </form>
      {!expanded && messages.length > 0 && <Button size="xs" variant="ghost" className="mt-1 text-muted-foreground" onClick={() => setOpen(true)}>Show the conversation</Button>}
    </div>
  </section>;
}

/** The follow-up email: drafted from the notes, kept on the meeting. Copy it or open it in the mail app; Perry sends nothing. */
function FollowUpDialog({ meeting, open, failed, onDraft, onOpenChange }: { meeting: MeetingView; open: boolean; failed: boolean; onDraft: () => Promise<unknown>; onOpenChange: (open: boolean) => void }) {
  const followUp = meeting.followUp;
  const writing = followUp?.state === "writing";
  const to = emailsOf(meeting.attendees);
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>Follow-up email</DialogTitle>
        <DialogDescription>Drafted from your notes and action items. Edit it here, then copy it or open it in your mail app; Perry doesn’t send anything.</DialogDescription>
      </DialogHeader>
      {writing ? <div role="status" className="flex items-center gap-3 py-6 text-sm"><Spinner />Drafting from your notes…</div>
        : <>
          {followUp?.state === "failed" && <p role="alert" className="text-sm text-destructive">{followUp.error ?? "Couldn’t draft this."}</p>}
          {followUp?.body !== undefined
            ? <FollowUpForm key={`${followUp.at}`} subject={followUp.subject ?? ""} body={followUp.body} to={to} />
            : !followUp && !failed && <div role="status" className="flex items-center gap-3 py-6 text-sm"><Spinner />Drafting from your notes…</div>}
        </>}
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>
        {(followUp || failed) && !writing && <ActionButton variant="outline" action={onDraft}><RefreshCwIcon />{followUp?.state === "done" ? "Draft again" : "Try again"}</ActionButton>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function FollowUpForm({ subject: first, body: text, to }: { subject: string; body: string; to: string[] }) {
  const [subject, setSubject] = useState(first);
  const [body, setBody] = useState(text);
  return <div className="grid gap-3">
    <p className="truncate text-xs text-muted-foreground" title={to.join(", ")}>{to.length ? `To: ${to.join(", ")}` : "No email addresses on this meeting’s invite; add them in your mail app."}</p>
    <Input aria-label="Subject" value={subject} maxLength={200} onChange={(event) => setSubject(event.target.value)} className="text-base sm:text-sm" />
    <Textarea aria-label="Email body" value={body} onChange={(event) => setBody(event.target.value)} className="min-h-64 text-base sm:text-sm" />
    <div className="flex flex-wrap justify-end gap-2">
      <ActionButton variant="outline" disabled={!body.trim()} action={async () => { await copyText(`Subject: ${subject}\n\n${body}`); toast.success("Follow-up copied."); }}><CopyIcon />Copy</ActionButton>
      <Button disabled={!body.trim()} nativeButton={false} render={<a href={mailtoHref(to, subject, body)} />}><MailIcon />Open in mail</Button>
    </div>
  </div>;
}

/** The transcript beside the notes: on a wide screen a column, on a narrow one over the page. */
function TranscriptPanel({ meeting, jump, onClose, onRewrite }: { meeting: MeetingView; jump?: { at: number; n: number }; onClose: () => void; onRewrite: () => void }) {
  const { dashboardKey: key } = useSession();
  const segments = useQuery(api.meetings.transcript, { key, id: meeting.id });
  const [visibleSegments, setVisibleSegments] = useState(200);
  const [search, setSearch] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const live = meeting.status === "listening" || meeting.status === "asked";
  const panel = useRef<HTMLElement>(null);
  // Below lg the panel covers the page, as a dialog does: the rest goes inert, the focus moves into the transcript
  // (not the search box, which would raise a phone's keyboard), and goes back to what opened it on close. Beside the
  // page on a wide screen it stays one more region to tab through.
  useEffect(() => {
    const aside = panel.current;
    if (!aside) return;
    const wide = window.matchMedia("(min-width: 64rem)");
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let covered: HTMLElement[] = [];
    const release = () => { for (const element of covered) element.inert = false; covered = []; };
    const cover = () => {
      release();
      if (wide.matches) return;
      for (let node: HTMLElement | null = aside; node && node !== document.body; node = node.parentElement) {
        for (const sibling of node.parentElement?.children ?? []) {
          // Live regions (the toasts' among them) stay heard: "Transcript copied" is said from inside the panel.
          if (sibling === node || !(sibling instanceof HTMLElement) || sibling.inert || sibling.matches("[aria-live], :has([data-sonner-toaster])")) continue;
          sibling.inert = true;
          covered.push(sibling);
        }
      }
      if (!aside.contains(document.activeElement)) box.current?.focus();
    };
    cover();
    wide.addEventListener("change", cover);
    return () => {
      wide.removeEventListener("change", cover);
      const full = !wide.matches;
      release();
      if (full && opener?.isConnected) opener.focus();
    };
  }, []);
  useLayoutEffect(() => {
    if (box.current && following.current) box.current.scrollTop = box.current.scrollHeight;
  }, [segments?.length]);
  // A time to show (an action item's, a search result's, one cited in the chat): the line said then is shown and marked, wherever it is among the earlier speech.
  const [marked, setMarked] = useState<number>();
  const jumped = useRef<number | undefined>(undefined);
  // The marked line is scrolled to once it is on the page, which after a search is cleared is a render later.
  const pending = useRef(false);
  useLayoutEffect(() => {
    if (!jump || !segments || jumped.current === jump.n) return;
    const said = segments.filter((segment) => segment.text);
    if (!said.length) return;
    jumped.current = jump.n;
    let index = 0;
    for (const [at, segment] of said.entries()) if (segment.startMs <= jump.at) index = at;
    setSearch("");
    setVisibleSegments((count) => Math.max(count, said.length - index));
    following.current = false;
    pending.current = true;
    setMarked(said[index].seq);
  }, [jump, segments]);
  useLayoutEffect(() => {
    const list = box.current;
    const line = marked === undefined || !pending.current ? null : list?.querySelector<HTMLElement>(`[data-seq="${marked}"]`);
    if (!list || !line) return;
    pending.current = false;
    list.scrollTop += line.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 3;
  }, [marked, jump?.n, search, visibleSegments]);
  // Memoised on what is filtered, so a line arriving while live (or a refetch of the same lines) filters once and draws one row.
  const shown = useMemo(() => {
    const needle = search.toLocaleLowerCase();
    return (segments ?? []).filter((segment) => segment.text && (!needle || segment.text.toLocaleLowerCase().includes(needle)));
  }, [segments, search]);
  return <aside ref={panel} aria-label="Transcript" onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) onClose(); }}
    className="fixed inset-0 z-30 flex flex-col bg-background lg:sticky lg:inset-auto lg:top-12 lg:z-0 lg:h-[calc(100dvh-3rem)] lg:w-[400px] lg:shrink-0 lg:border-l">
    <div className="flex items-center gap-2 px-4 pt-3 pb-2">
      <h2 className="flex-1 text-sm font-semibold">Transcript</h2>
      <ActionButton variant="ghost" size="sm" disabled={!shown.length} action={async () => { await copyText(transcriptText(shown)); toast.success(search ? "Matches copied." : "Transcript copied."); }}><CopyIcon />{search ? "Copy matches" : "Copy"}</ActionButton>
      <Button variant="ghost" size="icon-sm" aria-label="Close transcript" onClick={onClose}><XIcon /></Button>
    </div>
    <div className="relative px-4 pb-3">
      <SearchIcon aria-hidden className="pointer-events-none absolute left-7 top-2.5 size-4 text-muted-foreground" />
      <Input aria-label="Search transcript" placeholder="Search" value={search} onChange={(event) => setSearch(event.target.value)} className="pl-9 text-base sm:text-sm" />
    </div>
    <Speakers meeting={meeting} onRewrite={onRewrite} />
    <div ref={box} tabIndex={0} aria-label="Meeting transcript" className="min-h-0 flex-1 space-y-5 overflow-y-auto border-t px-4 pt-4 pb-8 outline-none"
      onScroll={(event) => { const el = event.currentTarget; following.current = el.scrollHeight - el.clientHeight - el.scrollTop < 40; }}>
      {shown.length > visibleSegments && <Button variant="ghost" size="sm" onClick={() => { following.current = false; setVisibleSegments((count) => count + 200); }}>Show earlier speech</Button>}
      {segments === undefined ? <ListSkeleton rows={3} /> : !segments.length ? <EmptyState title={live ? "Listening for the conversation" : "No speech transcribed"}>{meeting.status === "asked" ? "Keep the Perry desktop app open on your computer." : live ? "The first words appear after a phrase is transcribed. The local model downloads once on first use." : "Check your microphone and system audio before the next recording."}</EmptyState>
        : shown.slice(-visibleSegments).map((segment) => <TranscriptLine key={segment.seq} seq={segment.seq} name={segment.name ?? (segment.source === "you" ? "You" : "Others")}
          startMs={segment.startMs} text={segment.text} search={search} marked={segment.seq === marked} />)}
      {search && segments?.length && !shown.length ? <p className="text-sm text-muted-foreground">No matching speech.</p> : null}
    </div>
  </aside>;
}

/** One line of speech. Its inputs are plain values, so a refetch that hands back the same lines as new objects redraws none of them. */
const TranscriptLine = memo(function TranscriptLine({ seq, name, startMs, text, search, marked }: { seq: number; name: string; startMs: number; text: string; search: string; marked: boolean }) {
  return <div data-seq={seq} className={cn(marked && "-mx-2 -my-1 rounded-md bg-warning/15 px-2 py-1")}>
    <p className="mb-1 flex items-baseline gap-2 text-xs"><span className="font-medium">{name}</span><span className="tabular-nums text-muted-foreground">{clockOf(startMs)}</span></p>
    <p className="whitespace-pre-wrap text-sm leading-6"><Highlighted text={text} search={search} /></p>
  </div>;
});

/**
 * Who spoke, above the transcript: a chip for each voice, to name them once and have every line say it. A name Perry
 * heard from a voice it remembers says so and can be taken back ("Not them"); one the call itself used ("Thanks, Priya")
 * is only offered, for one tap. Nothing rewrites the notes until asked.
 */
function Speakers({ meeting, onRewrite }: { meeting: MeetingView; onRewrite: () => void }) {
  const { dashboardKey: key } = useSession();
  const view = useQuery(api.meetings.speakers, { key, id: meeting.id });
  const name = useMutation(api.meetings.nameSpeaker);
  const mine = useMutation(api.meetings.claimSpeaker);
  const notThem = useMutation(api.meetings.notThem);
  const dismiss = useMutation(api.meetings.dismissSuggestion);
  const [typing, setTyping] = useState<SpeakerView | null>(null);
  const [typed, setTyped] = useState("");
  const [renamed, setRenamed] = useState(false);
  if (!view?.speakers.length) return null;
  const rename = (speaker: SpeakerView, to: string) => {
    void attempt(() => name({ key, id: meeting.id, speaker: speaker.id, name: to })).then((ok) => { if (ok) setRenamed(true); });
  };
  const others = (speaker: SpeakerView) => [...new Set(view.attendees.map((each) => each.trim()).filter((each) => each && each !== speaker.label))];
  return <section aria-label="Speakers" className="border-t px-4 py-3">
    <h3 className="mb-2 text-xs font-medium text-muted-foreground">Who spoke</h3>
    <ul className="flex flex-wrap gap-1.5">
      {view.speakers.map((speaker) => <li key={speaker.id}>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="sm" className={cn("h-7 max-w-full gap-1.5 px-2 text-xs", !speaker.named && "border-dashed")} aria-label={`${speaker.label}, ${speaker.lines} ${speaker.lines === 1 ? "line" : "lines"}. Rename`} />}>
            <span className="truncate">{speaker.label}</span>
            {speaker.recognised && <span className="text-muted-foreground">recognised</span>}
            {speaker.suggested && <span aria-hidden className="size-1.5 rounded-full bg-primary" />}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <p className="line-clamp-2 px-2 py-1.5 text-xs text-muted-foreground">“{speaker.sample}”</p>
            {speaker.suggested && <>
              <DropdownMenuItem onClick={() => rename(speaker, speaker.suggested!)}><CheckIcon />It’s {speaker.suggested}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => void attempt(() => dismiss({ key, id: meeting.id, speaker: speaker.id }))}><XIcon />Not {speaker.suggested}</DropdownMenuItem>
              <DropdownMenuSeparator />
            </>}
            {speaker.recognised && <><DropdownMenuItem onClick={() => { setRenamed(true); void attempt(() => notThem({ key, id: meeting.id, speaker: speaker.id })); }}><XIcon />Not them</DropdownMenuItem><DropdownMenuSeparator /></>}
            {others(speaker).map((each) => <DropdownMenuItem key={each} onClick={() => rename(speaker, each)}>{each}</DropdownMenuItem>)}
            {speaker.source !== "you" && <DropdownMenuItem onClick={() => void attempt(() => mine({ key, id: meeting.id, speaker: speaker.id }))}>That’s me</DropdownMenuItem>}
            <DropdownMenuItem onClick={() => { setTyped(speaker.named ? speaker.label : ""); setTyping(speaker); }}><PencilIcon />Type a name…</DropdownMenuItem>
            {speaker.named && !speaker.calendar && speaker.source !== "you" && <DropdownMenuItem onClick={() => rename(speaker, "")}>Clear name</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </li>)}
    </ul>
    {renamed && view.written && <Button variant="link" size="sm" className="mt-1 h-auto px-0 text-xs" onClick={onRewrite}>Rewrite notes with names</Button>}
    <Dialog open={typing !== null} onOpenChange={(open) => { if (!open) setTyping(null); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Who is {typing?.label}?</DialogTitle>
          <DialogDescription>Every line of theirs shows this name. Perry remembers their voice on this computer only, if “Remember voices” is on in Settings.</DialogDescription>
        </DialogHeader>
        <form id="speaker-name" onSubmit={(event) => { event.preventDefault(); if (typing && typed.trim()) { rename(typing, typed); setTyping(null); } }}>
          <Input autoFocus aria-label="Name" value={typed} maxLength={60} onChange={(event) => setTyped(event.target.value)} className="text-base sm:text-sm" />
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setTyping(null)}>Cancel</Button>
          <Button type="submit" form="speaker-name" disabled={!typed.trim()}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}

/** The transcript line with what was searched for marked, matched as the filter matches it. */
function Highlighted({ text, search }: { text: string; search: string }) {
  if (!search) return <>{text}</>;
  const lower = text.toLocaleLowerCase();
  const needle = search.toLocaleLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at >= 0 && needle; at = lower.indexOf(needle, from)) {
    if (at > from) parts.push(text.slice(from, at));
    parts.push(<mark key={at} className="rounded-sm bg-warning/25 text-foreground">{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
  }
  parts.push(text.slice(from));
  return <>{parts}</>;
}

/** How soon after typing stops the lines' times are sent. */
const MARKS_DELAY_MS = 1500;

/**
 * When each line of the notes was written, sent as it goes (meetings.setTyped) so the write-up can set each beside what
 * was said then. The notes themselves are saved as ever. Lines already there when the page opened have no time of ours;
 * the server keeps the one it has. A line being typed keeps the time its first words were written. What is waiting is
 * sent when the page is left.
 */
function useTypedMarks(meetingId: MeetingView["id"], initial: string) {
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

/** Your notes during the call. `focus`: the cursor is in them when the page opens, ready to type. */
function MeetingNotes({ meetingId, note, focus }: { meetingId: MeetingView["id"]; note: NoteView; focus?: boolean }) {
  const { controller, state } = useNoteSaves(note);
  const marks = useTypedMarks(meetingId, note.content);
  const edit = (content: string) => { marks.edit(content); controller.edit({ content }); };
  const leave = () => { marks.flush(); void controller.flush(); };
  const content = state.draft?.content ?? note.content;
  const source = !useMemo(() => inspectMarkdown(note.content), [note.content]).supported;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = box.current;
    if (!focus || !root) return;
    // The rich editor mounts its text box after the first render, so it is focused when it is there; unless something
    // else (the title, say) has the focus by then.
    const place = () => {
      const target = root.querySelector<HTMLElement>("[data-note-editor], textarea");
      if (!target) return false;
      if (!document.activeElement || document.activeElement === document.body) target.focus();
      return true;
    };
    if (place()) return;
    const watch = new MutationObserver(() => { if (place()) watch.disconnect(); });
    watch.observe(root, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [focus]);
  return <div ref={box}>
    {(state.status === "error" || state.status === "conflict") && <p role="alert" className="mb-2 text-xs text-destructive">{state.error ?? "These notes changed elsewhere. Choose which version to keep."}</p>}
    {state.status === "conflict" && <div className="mb-3 flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => controller.keepMine()}>Keep my notes</Button><Button size="sm" variant="ghost" onClick={() => controller.useLatest()}>Load saved notes</Button></div>}
    {state.status === "error" && <Button size="sm" variant="outline" onClick={() => void controller.flush(true)}>Retry save</Button>}
    {source ? <Textarea aria-label="Meeting notes in Markdown" value={content} onChange={(event) => edit(event.target.value)} onBlur={leave} className="min-h-72 text-base" />
      : <NoteEditor label="Your notes" placeholder="Write what you want to remember…" value={content} onChange={edit} onBlur={leave} />}
  </div>;
}
