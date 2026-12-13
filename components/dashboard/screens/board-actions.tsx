"use client";

import Link from "next/link";
import { ArchiveIcon, LinkIcon, MessageSquareIcon, MoreHorizontalIcon, PauseIcon, PencilIcon, PlayIcon, PlusIcon, RefreshCwIcon, Trash2Icon, XIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useAction, useConvex, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { BoardThread } from "@/convex/board";
import type { InboxItem } from "@/convex/dashboard";
import type { JobView } from "@/convex/jobs";
import { enginesOf, modelKey, parseModelKey, type ModelOption } from "@/convex/lib/commands";
import { ENGINE_LABELS } from "@/convex/lib/engines";
import { summarize, type JobUseView } from "@/convex/lib/jobUsage";
import { ago, fullDate, useNow } from "@/lib/format";
import { describeSchedule } from "@/lib/when";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ActionButton, attempt } from "../common";
import { holdWithUndo, toastPlace } from "../undo-remove";
import { useDraft } from "../chat/chat-store";
import { GoalDialog, ScheduleDialog, TaskDialog, TaskDependenciesDialog, WatchDialog, type Editing } from "./work-forms";
import { ASK_AGAIN } from "@/convex/lib/plain";

/*
 * Everything the Work page and Needs you could do, from the Board: making a task, schedule, goal or watch from its
 * channel's header; changing, pausing, running or deleting one from its thread, and dismissing an update where it
 * shows. Its questions are answered through board-answers.tsx. The forms are Work's own (work-forms.tsx).
 */

/** A thread's raw id: "job:abc" is "abc". */
const rawId = (thread: string) => thread.slice(thread.indexOf(":") + 1);

/** What Needs you lists that the Board shows on a thread: a failure, a schedule's news, a watch that fired. */
export type Notice = Exclude<InboxItem, { kind: "question" }>;
const NOTICE_THREAD: Partial<Record<InboxItem["kind"], string>> = { "task-failed": "task", "job-error": "job", "job-result": "job", watch: "watch" };
/** The thread a notice is about, if the Board has one for it. */
export const noticeThread = (item: InboxItem) => NOTICE_THREAD[item.kind] ? `${NOTICE_THREAD[item.kind]}:${item.id}` : undefined;

/** Mark an update read; a grouped one (the same news several times) is marked read all at once. */
export function MarkUpdateRead({ notices: items, className, size = "sm" }: { notices: Notice[]; className?: string; size?: "xs" | "sm" }) {
  const { dashboardKey } = useSession();
  const dismiss = useMutation(api.dashboard.dismissInbox);
  return <ActionButton variant="outline" size={size} className={className} aria-label={`Mark read: ${items[0]?.title ?? "update"}`}
    action={() => dismiss({ key: dashboardKey, items: items.map(item => ({ kind: item.kind, id: item.id, at: item.at, revision: item.revision })) })}
    success={items.length > 1 ? `Marked ${items.length} read. History is kept.` : "Marked read. History is kept."}>Mark read</ActionButton>;
}

/** A question first, then a destructive action, as Work asked it. */
function useConfirm() {
  const [asking, setAsking] = useState<{ title: string; body: string; label: string; run: () => Promise<unknown>; success: string } | null>(null);
  const dialog = (
    <AlertDialog open={asking !== null} onOpenChange={(open) => { if (!open) setAsking(null); }}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{asking?.title}</AlertDialogTitle>
          <AlertDialogDescription>{asking?.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { if (asking) void attempt(asking.run, { success: asking.success }); setAsking(null); }}>{asking?.label}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { ask: setAsking, dialog };
}

// --- A channel's header: make one, and the channel's settings ----------------------------------------------------

const NEW: Record<string, string> = { tasks: "New task", jobs: "New schedule", goals: "New goal", watches: "New watch" };

/** The toolbar's button that makes a new one of the open source, and its dialogs. `data-w` words hide when it is narrow. */
export function ChannelActions({ channel, onCreated }: { channel?: string; onCreated?: (id: Id<"tasks">) => void }) {
  const { dashboardKey } = useSession();
  const [making, setMaking] = useState<string | null>(null);
  const work = useQuery(api.dashboard.getWork, making === "tasks" ? { key: dashboardKey } : "skip");
  const creation = channel && NEW[channel] ? channel : "tasks";
  const jobs = useQuery(api.jobs.listForDashboard, making === "jobs" ? { key: dashboardKey } : "skip");
  const label = NEW[creation];
  return (
    <>
      <Button variant="outline" size="sm" aria-label={label} title={`${label} (C)`} onClick={() => setMaking(creation)} data-new={creation}>
        <PlusIcon /><span data-w>{label}</span>
      </Button>
      {making === "tasks" && work && <TaskDialog open goals={work.goals} tasks={work.tasks} projectId={channel?.startsWith("project:") ? channel.slice(8) as Id<"projects"> : undefined} onCreated={onCreated} onClose={() => setMaking(null)} />}
      {making === "jobs" && jobs && <ScheduleDialog editing={{}} timezone={jobs.timezone} onClose={() => setMaking(null)} />}
      {making === "goals" && <GoalDialog editing={{}} onClose={() => setMaking(null)} />}
      {making === "watches" && <WatchDialog editing={{}} onClose={() => setMaking(null)} />}
    </>
  );
}

/** Waking the computer for schedules, and checking the watches now: in the toolbar while that source is shown. */
export function ChannelOptions({ channel }: { channel?: string }) {
  return channel === "jobs" ? <WakeOptions /> : channel === "watches" ? <WatchOptions /> : null;
}
function Options({ children }: { children: ReactNode }) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Channel options" title="More for this source" />}><MoreHorizontalIcon /></DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-64 text-sm">{children}</DropdownMenuContent>
  </DropdownMenu>;
}
function WakeOptions() {
  const { dashboardKey } = useSession();
  const jobs = useQuery(api.jobs.listForDashboard, { key: dashboardKey });
  const wake = useQuery(api.wake.get, { key: dashboardKey });
  const setWake = useMutation(api.wake.set);
  const now = useNow();
  if (!wake) return null;
  const status = !wake.enabled ? "What is due while it sleeps runs when it wakes." : wake.error ? wake.error
    : wake.at ? `Next wake ${ago(wake.at - 60_000, now)}, before ${wake.what ?? "the next job"}.` : "Nothing is due, so no wake is set.";
  return <Options><DropdownMenuGroup>
    <DropdownMenuCheckboxItem checked={wake.enabled} data-wake
      onCheckedChange={(enabled) => void attempt(() => setWake({ key: dashboardKey, enabled: Boolean(enabled) }), { success: enabled ? "Perry wakes this computer for what is due." : "Perry no longer wakes this computer." })}>
      Wake this computer for them
    </DropdownMenuCheckboxItem>
    <DropdownMenuLabel className={cn("text-xs font-normal text-pretty", wake.enabled && wake.error ? "text-warning" : "text-muted-foreground")}>{status}</DropdownMenuLabel>
    {jobs && <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Times are in {jobs.timezone}</DropdownMenuLabel>}
  </DropdownMenuGroup></Options>;
}
function WatchOptions() {
  const { dashboardKey } = useSession();
  const checkNow = useAction(api.dashboard.checkMonitorsNow);
  return <Options><DropdownMenuItem onClick={() => void attempt(() => checkNow({ key: dashboardKey }), { success: "Checked every watch that was due." })}><RefreshCwIcon />Check due watches now</DropdownMenuItem></Options>;
}

// --- A thread's own: its facts and what can be done with it ------------------------------------------------------

export type Action = { label: string; href?: string; run?: () => Promise<unknown>; success?: string; external?: boolean };

/**
 * What can be done with a thread beyond answering it: one primary action (a schedule's Run now, a watch's page), the
 * rest for its menu, the properties its kind adds (a schedule's timing and model), and the dialogs those open.
 */
export function useThreadActions(thread: BoardThread, task?: Doc<"tasks">, onArchived?: () => void) {
  const { dashboardKey } = useSession();
  const id = rawId(thread.id);
  const isTask = thread.kind === "task";
  const isJob = thread.kind === "job" || thread.kind === "heartbeat";
  const [editing, setEditing] = useState(false);
  const work = useQuery(api.dashboard.getWork, thread.kind === "goal" || thread.kind === "watch" || isTask && editing ? { key: dashboardKey } : "skip");
  const jobs = useQuery(api.jobs.listForDashboard, isJob ? { key: dashboardKey } : "skip");
  const models = useQuery(api.models.options, isJob ? { key: dashboardKey } : "skip")?.models;
  const preferred = useQuery(api.dashboard.getDefaultEngine, isJob ? { key: dashboardKey } : "skip");
  const now = useNow();
  const { ask, dialog } = useConfirm();
  const client = useConvex();

  const cancelTask = useMutation(api.dashboard.cancelTask);
  const runNow = useMutation(api.jobs.runNow);
  const setEnabled = useMutation(api.jobs.setEnabled);
  const removeJob = useMutation(api.jobs.removeFromDashboard);
  const setModel = useMutation(api.jobs.setModel);
  const keepOn = useMutation(api.jobs.keepOn);
  const toggleMonitor = useMutation(api.dashboard.toggleMonitor);
  const deleteMonitor = useMutation(api.dashboard.deleteMonitor);
  const goal = thread.kind === "goal" ? work?.goals.find((item) => item._id === id) : undefined;
  const monitor = thread.kind === "watch" ? work?.monitors.find((item) => item._id === id) : undefined;
  const job = isJob ? jobs?.jobs.find((item) => item.id === id) : undefined;
  const chat: Action | undefined = thread.chatId ? { label: "Open chat", href: `/chat/${thread.chatId}` } : undefined;

  let primary: Action | undefined;
  const more: Action[] = [];
  if (isTask) {
    const cancellable = task && (task.status === "running" || task.status === "blocked" || task.status === "queued");
    primary = chat;
    if (task?.status === "queued") more.push({ label: "Change what it waits for", run: async () => setEditing(true) });
    if (cancellable) {
      more.push({
        label: "Cancel task",
        run: async () => ask({ title: "Cancel this task?", body: `Perry stops working on “${thread.title}”. What it already did stays done.`, label: "Cancel task", run: () => cancelTask({ key: dashboardKey, taskId: task._id }), success: "Task cancelled." }),
      });
    }
  } else if (isJob && job) {
    primary = { label: "Run now", run: () => runNow({ key: dashboardKey, id: job.id }), success: `Running “${job.name}” now.` };
    more.push({ label: "Change", run: async () => setEditing(true) });
    more.push({ label: job.enabled ? "Pause" : "Resume", run: () => setEnabled({ key: dashboardKey, id: job.id, enabled: !job.enabled }), success: job.enabled ? "Paused." : "Resumed." });
    if (chat) more.push(chat);
    if (!job.builtin) {
      more.push({
        label: "Delete", run: async () => ask({ title: `Delete “${job.name}”?`, body: "It won't run again.", label: "Delete", run: () => removeJob({ key: dashboardKey, id: job.id }), success: "Schedule deleted." }),
      });
    }
  } else if (thread.kind === "watch" && monitor) {
    primary = { label: "Open page", href: monitor.url, external: true };
    more.push({ label: "Change", run: async () => setEditing(true) });
    more.push({ label: monitor.active ? "Pause" : "Resume", run: () => toggleMonitor({ key: dashboardKey, monitorId: monitor._id }), success: monitor.active ? "Watch paused." : "Watch resumed." });
    more.push({
      label: "Delete", run: async () => ask({ title: `Stop watching “${monitor.title}”?`, body: "The watch and its history are deleted.", label: "Delete", run: () => deleteMonitor({ key: dashboardKey, monitorId: monitor._id }), success: "Watch deleted." }),
    });
  } else if (thread.kind === "goal" && goal) {
    primary = { label: "Change", run: async () => setEditing(true) };
    more.push({ label: "Archive", run: async () => {
      holdWithUndo(client, { id: thread.id, calls: [{ path: "dashboard:archiveGoal", args: { key: dashboardKey, id: goal._id, archived: true } }], message: `Archived “${goal.title}”.`, failed: "Couldn't archive it", ...toastPlace() });
      onArchived?.();
    } });
  } else {
    primary = chat;
  }
  if (primary && chat && primary !== chat && !more.includes(chat)) more.unshift(chat);

  const rows: ReactNode[] = [];
  if (job) rows.push(...jobFields(job, jobs!.timezone, now, { models: models ?? [], preferred, dashboardKey, setModel, keepOn }));
  if (monitor) rows.push(<Row key="page" label="Page"><a href={monitor.url} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">{monitor.url}</a></Row>);
  if (monitor?.lastCheckedAt) rows.push(<Row key="checked" label="Checked">{ago(monitor.lastCheckedAt, now)}, then every {every(monitor.intervalMinutes)}</Row>);

  const dialogs = <>
    {dialog}
    {editing && task && work && <TaskDependenciesDialog key={task._id} task={task} tasks={work.tasks} dependencies={thread.dependencies ?? []} onClose={() => setEditing(false)} />}
    {editing && job && <ScheduleDialog key={job.id} editing={{ item: job }} timezone={jobs!.timezone} onClose={() => setEditing(false)} />}
    {editing && monitor && <WatchDialog key={monitor._id} editing={{ item: monitor }} onClose={() => setEditing(false)} />}
    {editing && goal && <GoalDialog key={goal._id} editing={{ item: goal } as Editing<Doc<"goals">>} onClose={() => setEditing(false)} />}
  </>;
  return { primary, more, rows, dialogs };
}

/** The rest of what can be done with it, behind the dots. */
export function MoreMenu({ actions, align = "end" }: { actions: Action[]; align?: "start" | "end" }) {
  if (!actions.length) return null;
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="More" title="More" data-more />}><MoreHorizontalIcon /></DropdownMenuTrigger>
    <DropdownMenuContent align={align} className="w-56 text-sm">
      {actions.map((item, index) => [
        index > 0 && DESTRUCTIVE.has(item.label) ? <DropdownMenuSeparator key={`sep-${index}`} /> : null,
        <MenuAct key={item.label} action={item} />,
      ])}
    </DropdownMenuContent>
  </DropdownMenu>;
}

const DESTRUCTIVE = new Set(["Delete", "Cancel task"]);
const MENU_ICON: Record<string, ReactNode> = {
  Change: <PencilIcon />, Archive: <ArchiveIcon />, "Change what it waits for": <PencilIcon />, Pause: <PauseIcon />, Resume: <PlayIcon />, Delete: <Trash2Icon />, "Cancel task": <XIcon />, "Open chat": <MessageSquareIcon />, "Copy link": <LinkIcon />,
};

function MenuAct({ action }: { action: Action }) {
  const destructive = DESTRUCTIVE.has(action.label);
  if (action.href) {
    return <DropdownMenuItem render={action.external ? <a href={action.href} target="_blank" rel="noopener noreferrer" /> : <Link href={action.href} />}>{MENU_ICON[action.label]}{action.label}</DropdownMenuItem>;
  }
  return (
    <DropdownMenuItem variant={destructive ? "destructive" : "default"} onClick={() => void attempt(action.run!, action.success ? { success: action.success } : {})}>
      {MENU_ICON[action.label]}{action.label}
    </DropdownMenuItem>
  );
}

export function Act({ action, variant = "outline" }: { action: Action; variant?: "outline" | "ghost" }) {
  const shared = { size: "sm", variant, "data-action": "" } as const;
  if (action.href) return <Button {...shared} nativeButton={false} render={action.external ? <a href={action.href} target="_blank" rel="noopener noreferrer" /> : <Link href={action.href} />}>{action.label}</Button>;
  return <ActionButton {...shared} action={action.run!} {...(action.success ? { success: action.success } : {})}>{action.label}</ActionButton>;
}

/** A result ready for review: accept it, or say what to change and Perry carries on from it. */
export function CompletionActions({ task, note = true }: { task: Doc<"tasks">; note?: boolean }) {
  const { dashboardKey } = useSession();
  const resolve = useMutation(api.tasks.resolveCompletionFromDashboard);
  const version = task.completion!.version;
  const [changes, setChanges] = useDraft(`task.${task._id}.changes.${version}`);
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const perform = async (action: "complete" | "continue", text?: string) => {
    if (pending.current) throw new Error("Please wait for the current action to finish.");
    pending.current = true;
    setSending(true);
    try { return await resolve({ key: dashboardKey, id: task._id, version, action, ...(text ? { changes: text } : {}) }); }
    finally { pending.current = false; setSending(false); }
  };
  return <div className="space-y-2" data-completion-actions>
    {note && <p className="text-xs text-muted-foreground">Perry saved this result and stopped for your review. Nothing is running.</p>}
    <div className="flex flex-wrap gap-2">
      <ActionButton disabled={sending} action={() => perform("complete")} success="Accepted. The task is done." data-accept>Accept</ActionButton>
    </div>
    <form data-ask-changes onSubmit={(event) => {
      event.preventDefault();
      const text = changes.trim();
      if (!text || pending.current) return;
      void attempt(() => perform("continue", text), { success: "Sent. Perry carries on from the saved result." }).then((ok) => { if (ok) setChanges(""); });
    }}>
      <InputGroup className="h-9">
        <InputGroupInput aria-label={`Changes for ${task.title}`} placeholder="Ask for changes…" maxLength={3500} value={changes} readOnly={sending} onChange={(event) => setChanges(event.target.value)} className="text-sm" />
        <InputGroupAddon align="inline-end">
          <InputGroupButton type="submit" size="xs" className="text-primary hover:text-primary" disabled={!changes.trim() || sending} aria-busy={sending || undefined}>Send</InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  </div>;
}

/** Answer the task's current question in place. */
export function Answer({ task, yesNo = false }: { task: Doc<"tasks">; yesNo?: boolean }) {
  const { dashboardKey } = useSession();
  const answerTask = useMutation(api.tasks.answerFromDashboard);
  const snooze = useMutation(api.taskDecisions.snoozeFromDashboard);
  const drop = useMutation(api.taskDecisions.dropFromDashboard);
  const version = task.decision?.version;
  const [answer, setAnswer] = useDraft(`task.${task._id}.answer.${version ?? ""}`);
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const perform = async (action: () => Promise<unknown>) => {
    if (pending.current) throw new Error("Please wait for your current answer to finish.");
    pending.current = true;
    setSending(true);
    try { return await action(); }
    finally { pending.current = false; setSending(false); }
  };
  // The expired approval is the question only until it is answered; a later question is an ordinary one.
  const expired = Boolean(task.expiredApprovalId && !task.approvalRecheck);
  return (
    <div className="space-y-3" data-decision-actions>
      {yesNo && !expired && <div className="flex flex-wrap gap-2">
        <ActionButton disabled={sending} action={() => perform(() => answerTask({ key: dashboardKey, id: task._id, answer: "Yes.", decisionVersion: version }))} success="Answered yes. It carries on." data-answer-yes>Yes</ActionButton>
        <ActionButton variant="outline" disabled={sending} action={() => perform(() => answerTask({ key: dashboardKey, id: task._id, answer: "No.", decisionVersion: version }))} success="Answered no." data-answer-no>No</ActionButton>
      </div>}
      {version && <div className="flex flex-wrap gap-2">
        {expired && <ActionButton disabled={sending} action={() => perform(() => answerTask({ key: dashboardKey, id: task._id, decisionVersion: version, answer: ASK_AGAIN }))}
          success="Perry will ask again before doing anything." data-answer-again>Ask again</ActionButton>}
        <ActionButton variant="outline" disabled={sending} action={() => perform(() => snooze({ key: dashboardKey, id: task._id, version, until: Date.now() + 86_400_000 }))}
          success="Reminded tomorrow. The question stays saved.">Remind me tomorrow</ActionButton>
        <ActionButton variant="outline" disabled={sending} action={() => perform(() => drop({ key: dashboardKey, id: task._id, version }))}
          confirm={{ title: "Drop this follow-up?", body: "Perry will stop asking about this request. Completed work stays saved.", label: "Drop follow-up" }} success="Follow-up dropped.">Drop</ActionButton>
      </div>}
    <form data-answer onSubmit={(event) => {
      event.preventDefault();
      const text = answer.trim();
      if (!text || pending.current) return;
      void attempt(() => perform(() => answerTask({ key: dashboardKey, id: task._id, answer: text, decisionVersion: version })), { success: "Answered. It carries on." })
        .then((ok) => { if (ok) setAnswer(""); });
    }}>
      <InputGroup className="h-9">
        <InputGroupInput aria-label={`Answer for ${task.title}`} placeholder={yesNo ? "Or reply in your own words" : "Reply…"} value={answer} readOnly={sending} onChange={(event) => setAnswer(event.target.value)} className="text-sm" />
        <InputGroupAddon align="inline-end">
          <InputGroupButton type="submit" size="xs" className="text-primary hover:text-primary" disabled={!answer.trim() || sending} aria-busy={sending || undefined}>answer</InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
    </div>
  );
}

/** A property: its name, and what it is. */
export function Row({ label, children, ...props }: { label: string; children: ReactNode } & Record<`data-${string}`, string | undefined>) {
  return <div className="grid min-h-7.5 grid-cols-[4.875rem_minmax(0,1fr)] px-2 py-1 leading-5.5" {...props}><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd></div>;
}

const every = (minutes: number) => minutes >= 60 && minutes % 60 === 0 ? (minutes === 60 ? "hour" : `${minutes / 60} hours`) : `${minutes} minutes`;

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const part = (count: number | undefined, what: string) => count === undefined ? "" : `${count.toLocaleString()} ${what}`;

/** What its runs used, quietly: today and the week, and a warning only when today is far above the job's other days. */
function tokenRow(use: JobUseView | undefined): ReactNode[] {
  if (!use) return [];
  const { today, week } = use;
  const detail = [part(week.input, "in"), part(week.cacheRead, "cache read"), part(week.cacheWrite, "cache write"), part(week.output, "out")].filter(Boolean).join(" · ");
  return [
    <Row key="tokens" label="Tokens" data-job-tokens={use.high ? "high" : "ok"}>
      <span title={`Last 7 days: ${detail}${use.last !== undefined ? `. Latest run: ${use.last.toLocaleString()}.` : ""}`} className="nums">
        <span className={use.high ? "text-warning" : undefined}>{today.runs ? `${compact.format(today.tokens)} today` : "None today"}</span>
        {today.runs > 1 && <span className="text-muted-foreground"> · {compact.format(Math.round(today.tokens / today.runs))} a run</span>}
        <span className="text-muted-foreground"> · {compact.format(week.tokens)} in 7 days</span>
        {use.high && <span className="text-warning"> · far above its usual</span>}
      </span>
    </Row>,
  ];
}

/** A schedule's own rows: when it runs, its model (changed here, as on Work), and where its last run went. */
function jobFields(job: JobView, timezone: string, now: number, { models, preferred, dashboardKey, setModel, keepOn }: {
  models: ModelOption[]; preferred: unknown; dashboardKey: string;
  setModel: (args: { key: string; id: Id<"jobs">; model?: string; engine?: NonNullable<Doc<"jobs">["engine"]> }) => Promise<unknown>;
  keepOn: (args: { key: string; id: Id<"jobs"> }) => Promise<unknown>;
}): ReactNode[] {
  const readable = job.trigger ? job.trigger.label : job.runAt !== undefined ? `Once, ${fullDate(job.runAt, timezone)}` : job.schedule ? describeSchedule(job.schedule) ?? job.schedule : "";
  const several = enginesOf(models).length > 1;
  const picked = job.model && job.engine ? modelKey(job.engine, job.model) : undefined;
  const items = [
    { value: "default", label: preferred === null ? "Automatic (no engine chosen)" : "Automatic" },
    ...models.map((item) => ({ value: modelKey(item.engine, item.id), label: several ? `${item.name} · ${ENGINE_LABELS[item.engine]}` : item.name })),
    ...(picked && !models.some((item) => modelKey(item.engine, item.id) === picked) ? [{ value: picked, label: `${job.model} (not offered, uses default)` }] : []),
  ];
  const moved = job.route?.movedFrom;
  return [
    <Row key="when" label="Runs">
      <span>{readable}{job.enabled && job.runAt === undefined && !job.trigger && <span className="text-muted-foreground"> · next {ago(job.nextRunAt, now)}</span>}{!job.enabled && <span className="text-muted-foreground"> · paused</span>}</span>
    </Row>,
    <Row key="model" label="Model">
      <Select items={items} value={picked ?? "default"} disabled={!models.length}
        onValueChange={(value) => void attempt(() => setModel({ key: dashboardKey, id: job.id, ...(!value || value === "default" ? {} : { model: parseModelKey(value).id, engine: parseModelKey(value).engine }) }),
          { success: !value || value === "default" ? "Perry picks its model from the next run." : "Model changed. It applies from the next run." })}>
        <SelectTrigger size="sm" aria-label={`Model for ${job.name}`} className="-my-1 -ml-2 h-7 max-w-full border-transparent bg-transparent px-2 text-[0.8125rem] shadow-none hover:bg-accent dark:bg-transparent" data-job-model><SelectValue /></SelectTrigger>
        <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
      </Select>
    </Row>,
    ...(job.routine ? [<Row key="routine" label="Access">Read-only routine</Row>] : []),
    ...tokenRow(summarize(job.tokenUse, now, timezone)),
    ...(job.waiting ? [<Row key="waiting" label="Waiting"><span className="text-warning">{job.waiting.why}</span></Row>] : []),
    ...(job.noEngine && job.enabled && !job.waiting ? [<Row key="engine" label="Waiting"><span className="text-muted-foreground">{job.noEngine}</span></Row>] : []),
    ...(moved && !job.stay && !job.waiting ? [
      <Row key="moved" label="Moved">
        <span className="text-warning">To {ENGINE_LABELS[job.route!.engine]}: {moved.why}. </span>
        <button type="button" className="underline underline-offset-2" onClick={() => void attempt(() => keepOn({ key: dashboardKey, id: job.id }), { success: `It stays on ${ENGINE_LABELS[moved.engine]} now.` })}>Keep on {ENGINE_LABELS[moved.engine]}</button>
      </Row>,
    ] : []),
  ];
}
