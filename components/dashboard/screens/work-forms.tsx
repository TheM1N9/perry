"use client";

import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { JobView } from "@/convex/jobs";
import { errorText, plural } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { TimePicker } from "@/components/ui/time-picker";
import { Checkbox } from "@/components/ui/checkbox";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ScheduleConflict } from "./schedule-conflict";
import type { TaskDependency } from "@/convex/tasks";

/**
 * Making and changing schedules, goals and page watches on the Work page, so
 * none of them needs a chat. Each saves through the same checks as the tool
 * Perry uses for it, and the server's reason shows when it refuses.
 */

/** What a dialog is doing: closed, making a new one, or changing one. */
export type Editing<T> = { item?: T } | null;

function FormDialog({ open, onClose, title, description, saving, onSave, action = "Save", children }: {
  open: boolean; onClose: () => void; title: string; description?: string; saving: boolean; onSave: () => void; action?: string; children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <form className="contents" onSubmit={(event) => { event.preventDefault(); onSave(); }}>
          <FieldGroup>{children}</FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving} aria-busy={saving || undefined}>{saving && <Spinner />}{action}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Save, then close; on a refusal, say why and stay open. */
function useSave(onClose: () => void) {
  const [saving, setSaving] = useState(false);
  const save = async (run: () => Promise<unknown>, success: string) => {
    setSaving(true);
    try {
      await run();
      toast.success(success);
      onClose();
    } catch (cause) {
      toast.error(`Couldn't save it: ${errorText(cause)}`);
    } finally {
      setSaving(false);
    }
  };
  return { saving, save };
}

function Choice({ label, value, items, onChange, id }: { label: string; value: string; items: Array<{ value: string; label: string }>; onChange: (value: string) => void; id: string }) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select items={items} value={value} onValueChange={(next) => { if (next) onChange(String(next)); }}>
        <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
      </Select>
    </Field>
  );
}

// --- Schedules ---------------------------------------------------------------

type Repeat = "daily" | "weekdays" | "weekly" | "monthly" | "once" | "custom" | "folder" | "event";
const REPEATS: Array<{ value: Repeat; label: string }> = [
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Every weekday" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
  { value: "once", label: "Once" },
  { value: "custom", label: "Custom (cron)" },
  { value: "folder", label: "When a file lands in a folder" },
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((label, index) => ({ value: String(index), label }));
const MONTH_DAYS = Array.from({ length: 28 }, (_, index) => ({ value: String(index + 1), label: `Day ${index + 1}` }));

type When = { repeat: Repeat; time: string; weekday: string; monthDay: string; cron: string; once: string; folder: string };

const pad = (n: number) => String(n).padStart(2, "0");
/** A time as the form keeps it ("2026-10-02T14:30"), on this browser's clock. */
const localInput = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** The form's reading of a job's time: one of the simple shapes when it is one, else its cron as written. */
function readWhen(job?: JobView): When {
  const base: When = { repeat: "daily", time: "08:00", weekday: "1", monthDay: "1", cron: job?.schedule ?? "", once: localInput(Date.now() + 3_600_000), folder: "" };
  if (!job) return base;
  // An app's event is set up by Perry in a chat, and kept as it is here.
  if (job.trigger) return job.trigger.kind === "folder" ? { ...base, repeat: "folder", folder: job.trigger.path ?? "" } : { ...base, repeat: "event" };
  if (job.runAt !== undefined) return { ...base, repeat: "once", once: localInput(job.runAt) };
  const match = /^(\d{1,2}) (\d{1,2}) (\S+) \* (\S+)$/.exec(job.schedule?.trim() ?? "");
  if (!match) return { ...base, repeat: "custom" };
  const [, minute, hour, dayOfMonth, dayOfWeek] = match;
  const time = `${pad(Number(hour))}:${pad(Number(minute))}`;
  if (dayOfMonth === "*" && dayOfWeek === "*") return { ...base, repeat: "daily", time };
  if (dayOfMonth === "*" && dayOfWeek === "1-5") return { ...base, repeat: "weekdays", time };
  if (dayOfMonth === "*" && /^[0-6]$/.test(dayOfWeek)) return { ...base, repeat: "weekly", time, weekday: dayOfWeek };
  if (/^([1-9]|1\d|2[0-8])$/.test(dayOfMonth) && dayOfWeek === "*") return { ...base, repeat: "monthly", time, monthDay: dayOfMonth };
  return { ...base, repeat: "custom" };
}

/** What the server is sent: a cron schedule, a one-time `at`, or a folder to watch. */
function writeWhen(when: When): { schedule?: string; at?: string; folder?: string } {
  if (when.repeat === "event") return {};
  if (when.repeat === "folder") return { folder: when.folder.trim() };
  if (when.repeat === "once") return { at: when.once ? new Date(when.once).toISOString() : undefined };
  if (when.repeat === "custom") return { schedule: when.cron.trim() };
  const [hour, minute] = when.time.split(":").map(Number);
  const at = `${minute || 0} ${hour || 0}`;
  if (when.repeat === "daily") return { schedule: `${at} * * *` };
  if (when.repeat === "weekdays") return { schedule: `${at} * * 1-5` };
  if (when.repeat === "weekly") return { schedule: `${at} * * ${when.weekday}` };
  return { schedule: `${at} ${when.monthDay} * *` };
}

export function ScheduleDialog({ editing, timezone, onClose }: { editing: Editing<JobView>; timezone: string; onClose: () => void }) {
  const { dashboardKey } = useSession();
  const saveJob = useMutation(api.jobs.saveFromDashboard);
  const notes = useQuery(api.notes.list, editing && !editing.item?.routine ? { key: dashboardKey } : "skip");
  const { saving, save } = useSave(onClose);
  // The live job changes on every run. Compare against the version the owner actually opened.
  const live = editing?.item;
  const [job, setJob] = useState(live);
  const builtin = Boolean(job?.builtin);
  const [name, setName] = useState(job?.name ?? "");
  const [prompt, setPrompt] = useState(job?.prompt ?? "");
  const [when, setWhen] = useState(() => readWhen(job));
  const [unchanged, setUnchanged] = useState(() => job && writeWhen(when));
  const [note, setNote] = useState(job?.noteId ?? "none");
  const noteItems = [{ value: "none", label: "No note" }, ...(notes ?? []).map((item) => ({ value: item.id as string, label: item.title }))];
  const change = (patch: Partial<When>) => setWhen((current) => ({ ...current, ...patch }));
  const time = writeWhen(when);
  // The picker displays minutes and normalises cron text. Leave the exact saved time alone until edited.
  const moved = !unchanged || time.schedule !== unchanged.schedule || time.at !== unchanged.at || time.folder !== unchanged.folder;
  const submit = () => {
    if (moved && when.repeat === "once" && !time.at) throw new Error("Choose a date and time.");
    if (moved && when.repeat === "custom" && !time.schedule) throw new Error("Enter a schedule.");
    return saveJob({
      key: dashboardKey, name, prompt, ...(moved ? time : {}), noteId: note === "none" ? null : note as Id<"notes">,
      ...(job ? { id: job.id, original: {
        name: job.name, prompt: job.prompt, schedule: job.schedule, runAt: job.runAt,
        folder: job.trigger?.path, noteId: job.noteId,
      } } : {}),
    });
  };
  // A built-in job's prompt comes from Perry's code; only when it runs is the owner's to change.
  // A job an event starts keeps its kind of event; a folder can move to another folder.
  const event = Boolean(job?.trigger);
  const repeats = builtin ? REPEATS.filter((item) => item.value !== "once" && item.value !== "folder")
    : job?.trigger?.kind === "folder" ? REPEATS.filter((item) => item.value === "folder")
      : job?.trigger ? [{ value: "event" as const, label: job.trigger.label }]
        : job ? REPEATS.filter((item) => item.value !== "folder") : REPEATS;

  return (
    <FormDialog open={editing !== null} onClose={onClose} saving={saving} action={job ? "Save" : "Create"}
      title={job ? `Change “${job.name}”` : "New schedule"}
      description={builtin ? "A built-in schedule keeps its own prompt; you can change when it runs."
        : event ? undefined : `Times are in ${timezone}.`}
      onSave={() => void save(submit, job ? "Schedule saved." : "Schedule made.")}>
      {job && live && !saving && <>
        <ScheduleConflict label="Name" original={job.name} saved={live.name} draft={name.trim()}
          choose={mine => { setJob({ ...job, name: live.name }); if (!mine) setName(live.name); }} />
        <ScheduleConflict label="Instructions" original={job.prompt} saved={live.prompt} draft={prompt.trim()}
          choose={mine => { setJob({ ...job, prompt: live.prompt }); if (!mine) setPrompt(live.prompt); }} />
        {moved && <ScheduleConflict label={job.trigger ? "Folder" : "Time"}
          original={job.trigger?.path ?? job.schedule ?? String(job.runAt)}
          saved={live.trigger?.path ?? live.schedule ?? String(live.runAt)}
          draft={time.folder ?? time.schedule ?? String(time.at && Date.parse(time.at))}
          display={live.runAt ? new Date(live.runAt).toLocaleString() : undefined}
          choose={mine => {
            setJob({ ...job, schedule: live.schedule, runAt: live.runAt, trigger: live.trigger });
            // “Keep mine” is an explicit edit even when both timestamps display the same minute.
            if (mine) setUnchanged(undefined);
            else {
              const next = readWhen(live);
              setUnchanged(writeWhen(next));
              setWhen(next);
            }
          }} />}
        <ScheduleConflict label="Destination note" original={job.noteId ?? "none"} saved={live.noteId ?? "none"} draft={note}
          display={noteItems.find(item => item.value === (live.noteId ?? "none"))?.label ?? "Another note"}
          choose={mine => { setJob({ ...job, noteId: live.noteId }); if (!mine) setNote(live.noteId ?? "none"); }} />
      </>}
      {!builtin && (
        <>
          <Field>
            <FieldLabel htmlFor="schedule-name">Name</FieldLabel>
            <Input id="schedule-name" value={name} maxLength={80} placeholder="Morning briefing" autoFocus onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="schedule-prompt">What Perry does</FieldLabel>
            <Textarea id="schedule-prompt" value={prompt} maxLength={4000} rows={4} placeholder="Summarise today's calendar and anything urgent in my inbox. If there is nothing, say nothing."
              onChange={(event) => setPrompt(event.target.value)} />
            <FieldDescription>{job?.routine ? "This routine can only read. Results stay in its chat." : "“Only tell me if…” keeps a quiet run silent."}</FieldDescription>
          </Field>
        </>
      )}
      <Choice id="schedule-repeat" label="When" value={when.repeat} items={repeats} onChange={(value) => change({ repeat: value as Repeat })} />
      {when.repeat === "weekly" && <Choice id="schedule-weekday" label="On" value={when.weekday} items={WEEKDAYS} onChange={(weekday) => change({ weekday })} />}
      {when.repeat === "monthly" && <Choice id="schedule-day" label="On" value={when.monthDay} items={MONTH_DAYS} onChange={(monthDay) => change({ monthDay })} />}
      {["daily", "weekdays", "weekly", "monthly"].includes(when.repeat) && (
        <Field>
          <FieldLabel htmlFor="schedule-time">At</FieldLabel>
          <TimePicker id="schedule-time" aria-label="At" value={when.time} onValueChange={(time) => change({ time })} />
        </Field>
      )}
      {when.repeat === "once" && (
        <Field>
          <FieldLabel htmlFor="schedule-once">Date and time</FieldLabel>
          <DatePicker id="schedule-once" time value={when.once ? new Date(when.once) : undefined} onValueChange={(at) => change({ once: localInput(at.getTime()) })} />
        </Field>
      )}
      {when.repeat === "folder" && (
        <Field>
          <FieldLabel htmlFor="schedule-folder">Folder</FieldLabel>
          <Input id="schedule-folder" value={when.folder} className="font-mono" placeholder="C:\Users\you\Downloads" required onChange={(event) => change({ folder: event.target.value })} />
          <FieldDescription>Its full path. Each new file starts a run.</FieldDescription>
        </Field>
      )}
      {when.repeat === "event" && job?.trigger?.kind === "app" && (
        <FieldDescription>Set up in a chat. For another event, delete it and ask Perry.</FieldDescription>
      )}
      {when.repeat === "custom" && (
        <Field>
          <FieldLabel htmlFor="schedule-cron">Cron schedule</FieldLabel>
          <Input id="schedule-cron" value={when.cron} className="font-mono" placeholder="0 9 * * 1-5" required onChange={(event) => change({ cron: event.target.value })} />
          <FieldDescription>Minute, hour, day of the month, month, day of the week.</FieldDescription>
        </Field>
      )}
      {!job?.routine && <Choice id="schedule-note" label="Also add each result to" value={note} items={noteItems} onChange={setNote} />}
    </FormDialog>
  );
}

// --- Tasks -------------------------------------------------------------------

/** A background task handed to Perry: what to call it, what to do, and the goal it serves. */
export function TaskDialog({ open, goals, tasks = [], projectId, onCreated, onClose }: { open: boolean; goals: Doc<"goals">[]; tasks?: Doc<"tasks">[]; projectId?: Id<"projects">; onCreated?: (id: Id<"tasks">) => void; onClose: () => void }) {
  const { dashboardKey } = useSession();
  const queue = useMutation(api.tasks.queueFromDashboard);
  const { saving, save } = useSave(onClose);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [goal, setGoal] = useState("none");
  const [project, setProject] = useState<string>(projectId ?? "none");
  const [dependsOn, setDependsOn] = useState<Id<"tasks">[]>([]);
  const projects = useQuery(api.projects.list, open ? { key: dashboardKey } : "skip");
  useEffect(() => { if (open) { setTitle(""); setPrompt(""); setGoal("none"); setProject(projectId ?? "none"); setDependsOn([]); } }, [open, projectId]);
  const items = [{ value: "none", label: "None" }, ...goals.filter((item) => item.status !== "done").map((item) => ({ value: item._id, label: item.title }))];
  return (
    <FormDialog open={open} onClose={onClose} saving={saving} action="Create" title="New task"
      onSave={() => void save(async () => {
        const id = await queue({ key: dashboardKey, title, prompt, ...(goal !== "none" ? { goalId: goal as Id<"goals"> } : {}), ...(project !== "none" ? { projectId: project as Id<"projects"> } : {}), ...(dependsOn.length ? { dependsOn } : {}) });
        onCreated?.(id);
      }, dependsOn.length ? "Queued. Perry starts after its prerequisites finish." : "Queued. Perry starts when he is free.")}>
      <Field>
        <FieldLabel htmlFor="task-title">Task</FieldLabel>
        <Input id="task-title" value={title} maxLength={160} placeholder="Compare three flats near work" autoFocus required onChange={(event) => setTitle(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="task-prompt">What to do</FieldLabel>
        <Textarea id="task-prompt" value={prompt} rows={5} maxLength={12000} placeholder="Find three 2-bedroom flats within 5 km of my office, under ₹40,000 a month, and put a comparison in a note in your files folder."
          onChange={(event) => setPrompt(event.target.value)} />
      </Field>
      {items.length > 1 && <Choice id="task-goal" label="For a goal" value={goal} items={items} onChange={setGoal} />}
      {!!projects?.length && <Choice id="task-project" label="Project" value={project} items={[{ value: "none", label: "No project" }, ...projects.map(item => ({ value: item.id, label: item.name }))]} onChange={setProject} />}
      {!!tasks.length && <TaskDependencyPicker tasks={tasks.map(item => ({ id: item._id, title: item.title, status: item.status }))} value={dependsOn} onChange={setDependsOn} />}
    </FormDialog>
  );
}

function TaskDependencyPicker({ tasks, value, onChange }: { tasks: TaskDependency[]; value: Id<"tasks">[]; onChange: (ids: Id<"tasks">[]) => void }) {
  const [search, setSearch] = useState("");
  const filtered = tasks.filter(task => `${task.title} ${task.status}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <fieldset className="min-w-0 space-y-2" data-dependency-picker>
    <legend className="text-sm font-medium">Wait for tasks{value.length ? ` (${value.length}/20)` : ""}</legend>
    <p className="text-xs text-muted-foreground">Starts only after every selected task finishes successfully. Their results are passed to Perry.</p>
    <Input type="search" aria-label="Find prerequisite tasks" placeholder="Find a task..." value={search} onChange={event => setSearch(event.target.value)} />
    <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border p-2">
      {filtered.map(task => <label key={task.id} className="flex min-h-8 cursor-pointer items-center gap-3 rounded px-1 text-sm hover:bg-muted">
        <Checkbox checked={value.includes(task.id)} disabled={!value.includes(task.id) && value.length >= 20} onCheckedChange={checked => onChange(checked ? [...value, task.id] : value.filter(id => id !== task.id))} />
        <span className="min-w-0 flex-1 break-words">{task.title}</span><span className="shrink-0 text-xs text-muted-foreground">{task.status}</span>
      </label>)}
      {!filtered.length && <p className="p-1 text-xs text-muted-foreground">No matching tasks. Try a different name.</p>}
    </div>
  </fieldset>;
}

export function TaskDependenciesDialog({ task, tasks, dependencies, onClose }: { task: Doc<"tasks">; tasks: Doc<"tasks">[]; dependencies: TaskDependency[]; onClose: () => void }) {
  const { dashboardKey } = useSession();
  const update = useMutation(api.tasks.setDependenciesFromDashboard);
  const { saving, save } = useSave(onClose);
  const [selected, setSelected] = useState(task.dependsOn ?? []);
  const options = new Map(dependencies.map(item => [item.id, item]));
  for (const item of tasks) if (item._id !== task._id) options.set(item._id, { id: item._id, title: item.title, status: item.status });
  return <FormDialog open title="Task prerequisites" description={task.title} onClose={onClose} saving={saving}
    onSave={() => void save(() => update({ key: dashboardKey, id: task._id, dependsOn: selected }), "Prerequisites updated.")}>
    <TaskDependencyPicker tasks={[...options.values()]} value={selected} onChange={setSelected} />
  </FormDialog>;
}

// --- Goals -------------------------------------------------------------------

const GOAL_STATUS = [
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
  { value: "done", label: "Done" },
];

export function GoalDialog({ editing, onClose }: { editing: Editing<Doc<"goals">>; onClose: () => void }) {
  const { dashboardKey } = useSession();
  const saveGoal = useMutation(api.dashboard.saveGoal);
  const { saving, save } = useSave(onClose);
  const goal = editing?.item;
  const [title, setTitle] = useState(goal?.title ?? "");
  const [description, setDescription] = useState(goal?.description ?? "");
  const [milestones, setMilestones] = useState(() => (goal?.milestones ?? []).map((milestone) => milestone.title).join("\n"));
  const [status, setStatus] = useState<Doc<"goals">["status"]>(goal?.status ?? "active");
  const [basedOn, setBasedOn] = useState(goal?.updatedAt);
  const changed = goal && basedOn !== goal.updatedAt;
  // A milestone kept by name keeps its tick.
  const done = new Set((goal?.milestones ?? []).filter((milestone) => milestone.done).map((milestone) => milestone.title.trim()));
  const list = milestones.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => ({ title: line, done: done.has(line) }));

  return (
    <FormDialog open={editing !== null} onClose={onClose} saving={saving} action={goal ? "Save" : "Create"}
      title={goal ? `Change “${goal.title}”` : "New goal"}
      onSave={() => void save(() => saveGoal({ key: dashboardKey, ...(goal ? { id: goal._id, status, expectedUpdatedAt: basedOn } : {}), title, description, milestones: list }), goal ? "Goal saved." : "Goal made.")}>
      {changed && !saving && <Alert variant="quiet"><AlertTitle>This goal was updated</AlertTitle><AlertDescription>Your draft is still here. Load the latest goal to review it before saving.</AlertDescription>
        <Button type="button" variant="outline" size="sm" className="mt-2 w-fit" onClick={() => { setTitle(goal.title); setDescription(goal.description ?? ""); setMilestones(goal.milestones.map(item => item.title).join("\n")); setStatus(goal.status); setBasedOn(goal.updatedAt); }}>Load latest</Button>
      </Alert>}
      <Field>
        <FieldLabel htmlFor="goal-title">Goal</FieldLabel>
        <Input id="goal-title" value={title} maxLength={160} placeholder="Run a half marathon by March" autoFocus required onChange={(event) => setTitle(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="goal-description">Why, or what counts (optional)</FieldLabel>
        <Textarea id="goal-description" value={description} rows={2} onChange={(event) => setDescription(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="goal-milestones">Milestones</FieldLabel>
        <Textarea id="goal-milestones" value={milestones} rows={5} placeholder={"Run 5 km without stopping\nRun 10 km\nSign up for the race"} onChange={(event) => setMilestones(event.target.value)} />
        <FieldDescription>One a line, up to 20.{list.length > 0 && ` ${plural(list.length, "milestone")}${done.size ? `, ${list.filter((item) => item.done).length} done` : ""}.`}</FieldDescription>
      </Field>
      {goal && <Choice id="goal-status" label="Status" value={status} items={GOAL_STATUS} onChange={(value) => setStatus(value as Doc<"goals">["status"])} />}
    </FormDialog>
  );
}

// --- Watches -----------------------------------------------------------------

const CONDITIONS = [
  { value: "change", label: "When anything changes" },
  { value: "contains", label: "When it contains some text" },
  { value: "price_below", label: "When the price drops below" },
];
const INTERVALS = [15, 30, 60, 180, 360, 720, 1440, 10080];
const every = (minutes: number) => minutes >= 60 && minutes % 60 === 0 ? `Every ${plural(minutes / 60, "hour")}` : `Every ${plural(minutes, "minute")}`;

export function WatchDialog({ editing, onClose }: { editing: Editing<Doc<"monitors">>; onClose: () => void }) {
  const { dashboardKey } = useSession();
  const saveMonitor = useMutation(api.dashboard.saveMonitor);
  const { saving, save } = useSave(onClose);
  const watch = editing?.item;
  const [title, setTitle] = useState(watch?.title ?? "");
  const [url, setUrl] = useState(watch?.url ?? "");
  const [condition, setCondition] = useState<Doc<"monitors">["condition"]>(watch?.condition ?? "change");
  const [value, setValue] = useState(watch?.value ?? "");
  const [interval, setInterval] = useState(String(watch?.intervalMinutes ?? 60));
  const intervals = [...new Set([...INTERVALS, Number(interval)])].sort((a, b) => a - b).map((minutes) => ({ value: String(minutes), label: every(minutes) }));

  return (
    <FormDialog open={editing !== null} onClose={onClose} saving={saving} action={watch ? "Save" : "Create"}
      title={watch ? `Change “${watch.title}”` : "Watch a page"}
      description="Public pages only. Changing the page or condition starts it over."
      onSave={() => void save(() => saveMonitor({
        key: dashboardKey, ...(watch ? { id: watch._id } : {}), title, url, condition, intervalMinutes: Number(interval),
        ...(condition === "change" ? {} : { value }),
      }), watch ? "Watch saved." : "Watching it.")}>
      <Field>
        <FieldLabel htmlFor="watch-url">Page</FieldLabel>
        <Input id="watch-url" type="url" value={url} placeholder="https://" autoFocus required onChange={(event) => setUrl(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="watch-title">Name</FieldLabel>
        <Input id="watch-title" value={title} maxLength={160} placeholder="Headphones back in stock" onChange={(event) => setTitle(event.target.value)} />
      </Field>
      <Choice id="watch-condition" label="Tell me" value={condition} items={CONDITIONS} onChange={(next) => setCondition(next as Doc<"monitors">["condition"])} />
      {condition !== "change" && (
        <Field>
          <FieldLabel htmlFor="watch-value">{condition === "contains" ? "Text to look for" : "Price"}</FieldLabel>
          <Input id="watch-value" value={value} maxLength={300} required placeholder={condition === "contains" ? "In stock" : "₹25,000"} onChange={(event) => setValue(event.target.value)} />
          {condition === "price_below" && <FieldDescription>With its currency (₹, $, €…). A plain number matches any.</FieldDescription>}
        </Field>
      )}
      <Choice id="watch-interval" label="How often" value={interval} items={intervals} onChange={setInterval} />
    </FormDialog>
  );
}
