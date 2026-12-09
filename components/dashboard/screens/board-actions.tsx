"use client";

import Link from "next/link";
import { ArchiveIcon, CheckIcon, MoreHorizontalIcon, PauseIcon, PencilIcon, PlayIcon, PlusIcon, RefreshCwIcon, Trash2Icon, XIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { BoardThread } from "@/convex/board";
import type { InboxItem } from "@/convex/dashboard";
import type { JobView } from "@/convex/jobs";
import { enginesOf, modelKey, parseModelKey, type ModelOption } from "@/convex/lib/commands";
import { ENGINE_LABELS } from "@/convex/lib/engines";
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
import { ApprovalCard } from "../approval-card";
import { useDraft } from "../chat/chat-store";
import { NativeQuestions } from "../chat/questions";
import { GoalDialog, ScheduleDialog, TaskDialog, TaskDependenciesDialog, WatchDialog, type Editing } from "./work-forms";
import { NeedQuestion } from "./board-needs";
import { ASK_AGAIN, askOf, isYesNo } from "@/convex/lib/plain";

/*
 * Everything the Work page and Needs you could do, from the Board: making a task, schedule, goal or watch from its
 * channel's header; changing, pausing, running or deleting one from its thread; answering a task's question,
 * reviewing an approval and dismissing an update where they show. The forms are Work's own (work-forms.tsx).
 */

const MENU = "w-52 text-sm";

/** A thread's raw id: "job:abc" is "abc". */
const rawId = (thread: string) => thread.slice(thread.indexOf(":") + 1);

/** What Needs you lists that the Board shows on a thread: a failure, a schedule's news, a watch that fired. */
export type Notice = Exclude<InboxItem, { kind: "question" }>;
const NOTICE_THREAD: Partial<Record<InboxItem["kind"], string>> = { "task-failed": "task", "job-error": "job", "job-result": "job", watch: "watch" };
/** The thread a notice is about, if the Board has one for it. */
export const noticeThread = (item: InboxItem) => NOTICE_THREAD[item.kind] ? `${NOTICE_THREAD[item.kind]}:${item.id}` : undefined;

/** Mark an update read; a grouped one (the same news several times) is marked read all at once. */
export function MarkUpdateRead({ notice, notices, className }: { notice?: Notice; notices?: Notice[]; className?: string }) {
  const { dashboardKey } = useSession();
  const dismiss = useMutation(api.dashboard.dismissInbox);
  const items = notices ?? (notice ? [notice] : []);
  return <ActionButton variant="outline" size="sm" className={className} aria-label={`Mark read: ${items[0]?.title ?? "update"}`}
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

/** The header's actions for the open channel or tab. `compact`: the icon alone, for a narrow header. */
export function ChannelActions({ channel, updates, notices, compact, onCreated }: { channel?: string; updates: boolean; notices: Notice[]; compact: boolean; onCreated?: (id: Id<"tasks">) => void }) {
  const { dashboardKey } = useSession();
  const [making, setMaking] = useState<string | null>(null);
  const work = useQuery(api.dashboard.getWork, making === "tasks" ? { key: dashboardKey } : "skip");
  const jobs = useQuery(api.jobs.listForDashboard, channel === "jobs" ? { key: dashboardKey } : "skip");
  const wake = useQuery(api.wake.get, channel === "jobs" ? { key: dashboardKey } : "skip");
  const setWake = useMutation(api.wake.set);
  const checkNow = useAction(api.dashboard.checkMonitorsNow);
  const dismiss = useMutation(api.dashboard.dismissInbox);
  const now = useNow();
  const creation = channel && NEW[channel] ? channel : "tasks";
  const label = NEW[creation];

  const menu: ReactNode[] = [];
  if (channel === "jobs" && wake) {
    const status = !wake.enabled ? "What is due while it sleeps runs when it wakes." : wake.error ? wake.error
      : wake.at ? `Next wake ${ago(wake.at - 60_000, now)}, before ${wake.what ?? "the next job"}.` : "Nothing is due, so no wake is set.";
    menu.push(
      <DropdownMenuGroup key="wake">
        <DropdownMenuCheckboxItem checked={wake.enabled} data-wake
          onCheckedChange={(enabled) => void attempt(() => setWake({ key: dashboardKey, enabled: Boolean(enabled) }), { success: enabled ? "Perry wakes this computer for what is due." : "Perry no longer wakes this computer." })}>
          Wake this computer for them
        </DropdownMenuCheckboxItem>
        <DropdownMenuLabel className={cn("text-xs font-normal text-pretty", wake.enabled && wake.error ? "text-warning" : "text-muted-foreground")}>{status}</DropdownMenuLabel>
        {jobs && <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Times are in {jobs.timezone}</DropdownMenuLabel>}
      </DropdownMenuGroup>,
    );
  }
  if (channel === "watches") {
    menu.push(<DropdownMenuItem key="check" onClick={() => void attempt(() => checkNow({ key: dashboardKey }), { success: "Checked every watch that was due." })}><RefreshCwIcon />Check due watches now</DropdownMenuItem>);
  }
  if (updates && notices.length > 0) {
    menu.push(<DropdownMenuItem key="dismiss" onClick={() => void attempt(() => dismiss({ key: dashboardKey, items: notices.map(({ kind, id, at, revision }) => ({ kind, id, at, revision })) }), { success: "Updates marked read. History is kept." })}><CheckIcon />Mark {notices.length === 1 ? "this update" : `these ${notices.length} updates`} read</DropdownMenuItem>);
  }

  return (
    <>
      {menu.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Channel options" />}><MoreHorizontalIcon /></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className={cn(MENU, "w-64")}>{menu}</DropdownMenuContent>
        </DropdownMenu>
      )}
      {label && (
        <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-xs" aria-label={label} onClick={() => setMaking(creation)} data-new={creation}>
          <PlusIcon />{!compact && label}
        </Button>
      )}
      {making === "tasks" && work && <TaskDialog open goals={work.goals} tasks={work.tasks} projectId={channel?.startsWith("project:") ? channel.slice(8) as Id<"projects"> : undefined} onCreated={onCreated} onClose={() => setMaking(null)} />}
      {making === "jobs" && jobs && <ScheduleDialog editing={{}} timezone={jobs.timezone} onClose={() => setMaking(null)} />}
      {making === "goals" && <GoalDialog editing={{}} onClose={() => setMaking(null)} />}
      {making === "watches" && <WatchDialog editing={{}} onClose={() => setMaking(null)} />}
    </>
  );
}

// --- A thread's own: its facts and what can be done with it ------------------------------------------------------

type Action = { label: string; href?: string; run?: () => Promise<unknown>; success?: string; external?: boolean };

/**
 * A thread's actions, under its state: one primary, the rest in a menu, as the viewer has them; and above them,
 * what a kind adds (a schedule's timing and model, a watch's page). An approval waiting on it is answered here.
 */
export function ThreadActions({ thread, task, question, approval, notice, shown = [], fields }: {
  thread: BoardThread; question?: string; approval?: string; notice?: Notice;
  task?: Doc<"tasks">;
  /** What the pane already says (its reason or result): an update that says the same is not said twice. */
  shown?: Array<string | undefined>;
  /** The pane's own key/value rows, which a kind's go after. */
  fields: ReactNode;
}) {
  const { dashboardKey } = useSession();
  const id = rawId(thread.id);
  const isTask = thread.kind === "task";
  const isJob = thread.kind === "job" || thread.kind === "heartbeat";
  const needWork = isTask || thread.kind === "goal" || thread.kind === "watch";
  const work = useQuery(api.dashboard.getWork, needWork ? { key: dashboardKey } : "skip");
  const jobs = useQuery(api.jobs.listForDashboard, isJob ? { key: dashboardKey } : "skip");
  const models = useQuery(api.models.options, isJob ? { key: dashboardKey } : "skip")?.models;
  const preferred = useQuery(api.dashboard.getDefaultEngine, isJob ? { key: dashboardKey } : "skip");
  const selectedApproval = useQuery(api.approvals.active, approval ? { key: dashboardKey, id: rawId(approval) } : "skip");
  const now = useNow(1_000);
  const { ask, dialog } = useConfirm();
  const [editing, setEditing] = useState(false);

  const cancelTask = useMutation(api.dashboard.cancelTask);
  const snooze = useMutation(api.taskDecisions.snoozeFromDashboard);
  const runNow = useMutation(api.jobs.runNow);
  const setEnabled = useMutation(api.jobs.setEnabled);
  const removeJob = useMutation(api.jobs.removeFromDashboard);
  const setModel = useMutation(api.jobs.setModel);
  const keepOn = useMutation(api.jobs.keepOn);
  const toggleMonitor = useMutation(api.dashboard.toggleMonitor);
  const deleteMonitor = useMutation(api.dashboard.deleteMonitor);
  const archiveGoal = useMutation(api.dashboard.archiveGoal);
  const dismiss = useMutation(api.dashboard.dismissInbox);

  // A task's question as the owner reads it; a chat's own questions are answered by NativeQuestions below.
  const need = thread.need && question === thread.question ? thread.need : question ? askOf(question) : undefined;
  const goal = thread.kind === "goal" ? work?.goals.find((item) => item._id === id) : undefined;
  const monitor = thread.kind === "watch" ? work?.monitors.find((item) => item._id === id) : undefined;
  const job = isJob ? jobs?.jobs.find((item) => item.id === id) : undefined;
  const pending = selectedApproval && selectedApproval.expiresAt > now ? selectedApproval : null;
  const chat: Action | undefined = thread.chatId ? { label: "open chat", href: `/chat/${thread.chatId}` } : undefined;

  let primary: Action | undefined;
  const more: Action[] = [];
  const extra: ReactNode[] = [];
  if (isTask) {
    const cancellable = task && (task.status === "running" || task.status === "blocked" || task.status === "queued");
    primary = chat;
    if (task?.status === "queued") more.push({ label: "edit prerequisites", run: async () => setEditing(true) });
    if (task?.status === "blocked" && task.decision) {
      const version = task.decision.version;
      more.push({ label: "remind me in a day", run: () => snooze({ key: dashboardKey, id: task._id, version, until: Date.now() + 86_400_000 }), success: "Snoozed for a day." });
    }
    if (cancellable) {
      more.push({
        label: "cancel task",
        run: async () => ask({ title: "Cancel this task?", body: `Perry stops working on “${thread.title}”. What it already did stays done.`, label: "Cancel task", run: () => cancelTask({ key: dashboardKey, taskId: task._id }), success: "Task cancelled." }),
      });
    }
  } else if (isJob && job) {
    primary = { label: "run now", run: () => runNow({ key: dashboardKey, id: job.id }), success: `Running “${job.name}” now.` };
    more.push({ label: "change", run: async () => setEditing(true) });
    more.push({ label: job.enabled ? "pause" : "resume", run: () => setEnabled({ key: dashboardKey, id: job.id, enabled: !job.enabled }), success: job.enabled ? "Paused." : "Resumed." });
    if (chat) more.push(chat);
    if (!job.builtin) {
      more.push({
        label: "delete", run: async () => ask({ title: `Delete “${job.name}”?`, body: "It won't run again.", label: "Delete", run: () => removeJob({ key: dashboardKey, id: job.id }), success: "Schedule deleted." }),
      });
    }
  } else if (thread.kind === "watch" && monitor) {
    primary = { label: "open page", href: monitor.url, external: true };
    more.push({ label: "change", run: async () => setEditing(true) });
    more.push({ label: monitor.active ? "pause" : "resume", run: () => toggleMonitor({ key: dashboardKey, monitorId: monitor._id }), success: monitor.active ? "Watch paused." : "Watch resumed." });
    more.push({
      label: "delete", run: async () => ask({ title: `Stop watching “${monitor.title}”?`, body: "The watch and its history are deleted.", label: "Delete", run: () => deleteMonitor({ key: dashboardKey, monitorId: monitor._id }), success: "Watch deleted." }),
    });
  } else if (thread.kind === "goal" && goal) {
    primary = { label: "change", run: async () => setEditing(true) };
    // Set aside rather than deleted: Undo brings it straight back.
    more.push({ label: "archive", run: async () => {
      await archiveGoal({ key: dashboardKey, id: goal._id, archived: true });
      toast.success(`Archived “${goal.title}”.`, { action: { label: "Undo", onClick: () => void attempt(() => archiveGoal({ key: dashboardKey, id: goal._id, archived: false }), { success: "Goal is back." }) } });
    } });
  } else {
    primary = chat;
  }
  if (primary && chat && primary !== chat && !more.includes(chat)) more.unshift(chat);

  const kindFields: ReactNode[] = [];
  if (job) kindFields.push(...jobFields(job, jobs!.timezone, now, { models: models ?? [], preferred, dashboardKey, setModel, keepOn }));
  if (monitor) kindFields.push(<Row key="page" label="page"><a href={monitor.url} target="_blank" rel="noopener noreferrer" className="font-mono text-xs underline-offset-2 hover:underline">{monitor.url}</a></Row>);
  if (monitor?.lastCheckedAt) kindFields.push(<Row key="checked" label="checked"><span>{ago(monitor.lastCheckedAt, now)}, then every {every(monitor.intervalMinutes)}</span></Row>);
  const same = (text: string) => text.trim().replace(/\s+/g, " ");
  if (notice && !shown.some((text) => text && same(text) === same(notice.text))) kindFields.push(<Row key="notice" label="for you"><span className="whitespace-pre-wrap">{notice.text}</span></Row>);

  return (
    <>
      <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
        {question && <Row label="question">{need ? <NeedQuestion need={need} /> : <span className="whitespace-pre-wrap text-sm">{question}</span>}</Row>}
        {fields}
        {kindFields}
      </dl>
      {/* An approval is answered where it is read; one that has expired since says so. */}
      {approval && (pending
        ? <div className="rounded-lg border border-warning/35 py-1 text-sm [&_pre]:px-2.5 [&_pre]:py-2 [&_pre]:text-[13px] [&_pre]:[overflow-wrap:normal]" data-approval-card><ApprovalCard approval={pending} now={now} showChat={false} bare /></div>
        : selectedApproval === undefined ? <p role="status" className="text-xs text-muted-foreground">Loading approval…</p> : <p className="text-xs text-muted-foreground">That approval was answered or has expired.</p>)}
      {question && task?.status === "blocked" && <Answer key={task.decision?.version ?? task._id} task={task} yesNo={Boolean(need && isYesNo(need.question))} />}
      {task?.completion && task.status === "blocked" && <CompletionActions key={task.completion.version} task={task} />}
      {notice && <MarkUpdateRead notice={notice} className="w-fit" />}
      {extra}
      {thread.chatId && <NativeQuestions conversationId={thread.chatId} />}
      {(primary || more.length > 0) && (
        <div className="flex items-center gap-1.5">
          {primary && !question && !pending && <Act action={primary} primary />}
          {primary && (question || pending) && <Act action={primary} />}
          {more.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="secondary" size="icon-sm" aria-label="More" data-more />}><MoreHorizontalIcon /></DropdownMenuTrigger>
              <DropdownMenuContent align="start" className={MENU}>
                {more.map((item, index) => [
                  item.label === "delete" || item.label === "cancel task" ? <DropdownMenuSeparator key={`sep-${index}`} /> : null,
                  <MenuAct key={item.label} action={item} />,
                ])}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
      {dialog}
      {editing && task && work && <TaskDependenciesDialog key={task._id} task={task} tasks={work.tasks} dependencies={thread.dependencies ?? []} onClose={() => setEditing(false)} />}
      {editing && job && <ScheduleDialog key={job.id} editing={{ item: job }} timezone={jobs!.timezone} onClose={() => setEditing(false)} />}
      {editing && monitor && <WatchDialog key={monitor._id} editing={{ item: monitor }} onClose={() => setEditing(false)} />}
      {editing && goal && <GoalDialog key={goal._id} editing={{ item: goal } as Editing<Doc<"goals">>} onClose={() => setEditing(false)} />}
    </>
  );
}

const MENU_ICON: Record<string, ReactNode> = {
  change: <PencilIcon />, archive: <ArchiveIcon />, "edit prerequisites": <PencilIcon />, pause: <PauseIcon />, resume: <PlayIcon />, delete: <Trash2Icon />, "cancel task": <XIcon />, "dismiss update": <CheckIcon />,
};

function MenuAct({ action }: { action: Action }) {
  const destructive = action.label === "delete" || action.label === "cancel task";
  if (action.href) {
    return <DropdownMenuItem render={action.external ? <a href={action.href} target="_blank" rel="noopener noreferrer" /> : <Link href={action.href} />}>{action.label}</DropdownMenuItem>;
  }
  return (
    <DropdownMenuItem variant={destructive ? "destructive" : "default"} onClick={() => void attempt(action.run!, action.success ? { success: action.success } : {})}>
      {MENU_ICON[action.label]}{action.label}
    </DropdownMenuItem>
  );
}

function Act({ action, primary = false }: { action: Action; primary?: boolean }) {
  const variant = primary ? "default" : "outline";
  if (action.href) {
    return <Button size="sm" variant={variant} data-action render={action.external ? <a href={action.href} target="_blank" rel="noopener noreferrer" /> : <Link href={action.href} />}>{action.label}</Button>;
  }
  return <ActionButton size="sm" variant={variant} data-action action={action.run!} {...(action.success ? { success: action.success } : {})}>{action.label}</ActionButton>;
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

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd></>;
}

const every = (minutes: number) => minutes >= 60 && minutes % 60 === 0 ? (minutes === 60 ? "hour" : `${minutes / 60} hours`) : `${minutes} minutes`;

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
    <Row key="when" label="runs">
      <span>{readable}{job.enabled && job.runAt === undefined && !job.trigger && <span className="text-muted-foreground"> · next {ago(job.nextRunAt, now)}</span>}{!job.enabled && <span className="text-muted-foreground"> · paused</span>}</span>
    </Row>,
    <Row key="model" label="model">
      <Select items={items} value={picked ?? "default"} disabled={!models.length}
        onValueChange={(value) => void attempt(() => setModel({ key: dashboardKey, id: job.id, ...(!value || value === "default" ? {} : { model: parseModelKey(value).id, engine: parseModelKey(value).engine }) }),
          { success: !value || value === "default" ? "Perry picks its model from the next run." : "Model changed. It applies from the next run." })}>
        <SelectTrigger size="sm" aria-label={`Model for ${job.name}`} className="-my-1 h-6 max-w-56 text-xs" data-job-model><SelectValue /></SelectTrigger>
        <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
      </Select>
    </Row>,
    ...(job.waiting ? [<Row key="waiting" label="waiting"><span className="text-warning">{job.waiting.why}</span></Row>] : []),
    ...(job.noEngine && job.enabled && !job.waiting ? [<Row key="engine" label="waiting"><span className="text-muted-foreground">{job.noEngine}</span></Row>] : []),
    ...(moved && !job.stay && !job.waiting ? [
      <Row key="moved" label="moved">
        <span className="text-warning">To {ENGINE_LABELS[job.route!.engine]}: {moved.why}. </span>
        <button type="button" className="underline underline-offset-2" onClick={() => void attempt(() => keepOn({ key: dashboardKey, id: job.id }), { success: `It stays on ${ENGINE_LABELS[moved.engine]} now.` })}>Keep on {ENGINE_LABELS[moved.engine]}</button>
      </Row>,
    ] : []),
  ];
}
