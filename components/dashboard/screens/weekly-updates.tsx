"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import { ArrowLeftIcon, CalendarClockIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, FileTextIcon, FolderIcon, MailIcon, PlusIcon, ShieldCheckIcon } from "lucide-react";
import { useAction, useConvex, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { ConnectedAccount } from "@/convex/composio";
import type { Policy } from "@/convex/lib/weekly";
import { dayOf } from "@/convex/lib/jobUsage";
import { errorText, fullDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ActionButton } from "../common";

type View = FunctionReturnType<typeof api.autopilot.list>;
type Item = View["items"][number];
type Run = Doc<"autopilotRuns">;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const LABELS: Record<Run["state"], string> = {
  preparing: "Preparing", reading: "Reading calendar", review: "Needs review", approved: "Approved", dispatching: "Sending",
  sent: "Accepted by Gmail", failed: "Failed", cancelled: "Cancelled", uncertain: "Check Sent", declined: "Declined", skipped: "Skipped",
};
const muted = "text-[13px] leading-5 text-muted-foreground";
const layout = "grid gap-3 sm:grid-cols-2";
const select = "h-9 w-full min-w-0 truncate rounded-lg border border-input bg-background px-2 text-sm font-normal focus-visible:ring-2 focus-visible:ring-ring";
const footer = "flex flex-wrap items-center justify-end gap-2 border-t pt-4";
const amount = (minor: number, currency: string) => (minor / 100).toLocaleString(undefined, { currency, style: "currency", currencyDisplay: "code" });
const stamp = (at: number, zone: string) => fullDate(at, zone);
const times = (plan: Policy) => `Every ${DAYS[plan.weekday]} at ${plan.clock}`;
const changed = () => new Error("This changed or expired. Review the current version before continuing.");

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1.5 text-[13px] font-medium">{label}{children}</label>;
}

function Line({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return <div className="flex min-w-0 gap-3">
    <div className="mt-0.5 text-muted-foreground [&_svg]:size-4">{icon}</div>
    <div className="min-w-0 [overflow-wrap:anywhere]"><dt className="font-medium">{label}</dt><dd className={muted}>{children}</dd></div>
  </div>;
}

function Scope({ spec, zone, computer, now, used = 0 }: { spec: Policy; zone: string; computer: string; now?: boolean; used?: number }) {
  return <dl className="grid gap-3">
    <Line label={now ? "First draft now, then weekly" : "Weekly preparation"} icon={<CalendarClockIcon />}>
      {times(spec)} in {zone} until {stamp(spec.endsAt, zone)}. Up to {spec.maxRuns - used} more runs on {computer} while it is the main computer. Missed weeks are skipped.
      {now && " This draft also covers any start due in the next hour."}
    </Line>
    <Line label="Read the last 7 days" icon={<FolderIcon />}>
      Up to 15 updated .md and .txt filenames directly in <span className="font-medium text-foreground">{spec.folder}</span>. No contents, hidden files, links or subfolders.
      {" "}Up to 15 event titles from the primary Google Calendar on <span className="font-medium text-foreground">{spec.calendarAccount}</span>. Private and confidential events are excluded.
    </Line>
    <Line label="Only send what you approve" icon={<MailIcon />}>
      A plain-text draft from Gmail account <span className="font-medium text-foreground">{spec.mailAccount}</span> to <span className="font-medium text-foreground">{spec.recipient}</span>. You review each message. Success means Gmail accepted it.
    </Line>
    <Line label="Monthly limits" icon={<ShieldCheckIcon />}>
      {spec.maxTokens.toLocaleString()} model tokens · {amount(spec.maxSpend, spec.currency)} for paid services.
      {" "}This template uses no model or paid add-ons. Limits reset on the first of each month. They never authorize purchases.
    </Line>
  </dl>;
}

function Setup({ data, item, back, saved }: { data: View; item?: Item; back?: () => void; saved: (id: Id<"autopilots">) => void }) {
  const { dashboardKey: key } = useSession();
  const plan = item?.plan;
  const zone = plan?.zone ?? data.zone;
  const client = useConvex();
  const save = useMutation(api.autopilot.save);
  const getAccounts = useAction(api.dashboard.getConnectedAccounts, { refresh: false });
  const [accounts, setAccounts] = useState<ConnectedAccount[]>();
  const [refresh, setRefresh] = useState(0);
  const [preview, setPreview] = useState<FunctionReturnType<typeof api.autopilot.preview>>();
  const [checking, setChecking] = useState(false);
  const [now, setNow] = useState(!plan);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let disposed = false;
    void getAccounts({ key, quick: refresh === 0 }).then(({ accounts }) => {
      if (!disposed) setAccounts(accounts.filter(a => a.status === "ACTIVE" && !a.authExpiredAt));
    }, () => { if (!disposed) setAccounts([]); });
    return () => { disposed = true; };
  }, [key, getAccounts, refresh]);
  const choose = (toolkit: string, field: "mailAccount" | "calendarAccount", label: string) => {
    const options = accounts?.filter(a => a.toolkit === toolkit);
    return <Field label={label}>
      <select className={select} name={field} required disabled={!options?.length} key={options?.map(a => a.id).join(",")}
        defaultValue={options?.find(a => a.id === plan?.[field])?.id ?? (!plan && options?.length === 1 ? options[0].id : "")}>
        <option value="">{!accounts ? "Checking accounts…" : !options?.length ? "Connect in Settings" : "Choose account"}</option>
        {options?.map(a => <option key={a.id} value={a.id}>{a.account ? `${a.account} · ` : ""}{a.id}</option>)}
      </select>
    </Field>;
  };
  const connected = !!accounts?.some(a => a.toolkit === "gmail") && accounts.some(a => a.toolkit === "googlecalendar");
  const [end] = useState(() => dayOf(plan?.endsAt ?? Date.now() + 90 * 86_400_000, zone));
  return <>
    <div className="flex items-center gap-2 pr-5">
      {(back || preview) && <Button variant="ghost" size="icon-sm" aria-label="Back" onClick={preview ? () => setPreview(undefined) : back}><ArrowLeftIcon /></Button>}
      <div><h3 className="font-medium">{preview ? "Review what Perry can do" : plan ? "Edit schedule" : "New client update"}</h3>
        <p className={muted}>{preview ? "You own this schedule. Each send still needs your approval." : "Perry prepares a draft. You edit and approve each email."}</p>
      </div>
    </div>
    <form hidden={!!preview} onSubmit={async event => {
      event.preventDefault();
      if (checking || preview) return;
      const form = new FormData(event.currentTarget);
      const get = (name: string) => String(form.get(name) ?? "").trim();
      setProblem("");
      setChecking(true);
      try {
        const policy = { purpose: get("purpose"), folder: get("folder"), recipient: get("recipient"), calendarAccount: get("calendarAccount"),
          mailAccount: get("mailAccount"), weekday: Number(get("weekday")), clock: get("clock"), endsAt: get("end"), maxRuns: Number(get("runs")),
          maxTokens: Number(get("tokens")), maxSpend: Math.round(Number(get("spend")) * 100), currency: get("currency") as Policy["currency"] };
        setPreview(await client.query(api.autopilot.preview, { key, id: plan?._id, policy }));
      } catch (error) { setProblem(errorText(error)); }
      finally { setChecking(false); }
    }}>
      <fieldset disabled={checking} className="grid min-w-0 gap-4">
        <div className={layout}>
          <Field label="Purpose and subject"><Input name="purpose" placeholder="Atlas weekly update" required maxLength={100} defaultValue={plan?.purpose} /></Field>
          <Field label="One recipient"><Input type="email" name="recipient" required maxLength={254} placeholder="client@example.com" defaultValue={plan?.recipient} /></Field>
        </div>
        <Field label={`Project folder on ${data.computer}`}><Input name="folder" required maxLength={2048} placeholder="Absolute path to your project folder" defaultValue={plan?.folder} /></Field>
        <div className={layout}>
          {choose("googlecalendar", "calendarAccount", "Google Calendar")}
          {choose("gmail", "mailAccount", "Send from Gmail")}
        </div>
        {accounts && !connected && <div className={muted}>Connect Google Calendar and Gmail in Settings to continue. <button type="button" className="underline" onClick={() => setRefresh(n => n + 1)}>Check again</button></div>}
        <div className="grid grid-cols-2 gap-3 border-t pt-4 sm:grid-cols-[1.1fr_1fr_1.3fr_.7fr]">
          <Field label="Repeat on"><select name="weekday" className={select} defaultValue={plan?.weekday ?? 5}>{DAYS.map((day, i) => <option key={day} value={i}>{day}</option>)}</select></Field>
          <Field label="Time"><Input type="time" name="clock" required defaultValue={plan?.clock ?? "16:00"} /></Field>
          <Field label="End date"><Input name="end" type="date" className="min-w-0" required defaultValue={end} /></Field>
          <Field label="Run limit"><Input name="runs" type="number" min={(plan?.started ?? 0) + 1} max={53} required defaultValue={plan?.maxRuns ?? 12} /></Field>
        </div>
        <div className="-mt-2 flex flex-wrap items-center justify-between gap-2">
          <span className={muted}>{zone} · {plan?.started ?? 0} runs used</span>
          {!plan && <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={now} onChange={e => setNow(e.target.checked)} />Prepare the first draft now</label>}
        </div>
        <details className="group rounded-lg border px-3 py-2.5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[13px] font-medium">
            Monthly limits <span className="ml-auto font-normal text-muted-foreground">No paid actions by default</span><ChevronDownIcon className="size-4 group-open:rotate-180" />
          </summary>
          <div className="mt-3 grid grid-cols-3 gap-3">
            <Field label="Model tokens"><Input name="tokens" type="number" required min={0} max={1_000_000_000} defaultValue={plan?.maxTokens ?? 0} /></Field>
            <Field label="Paid services"><Input name="spend" type="number" required min={0} step="0.01" max={1_000_000} defaultValue={(plan?.maxSpend ?? 0) / 100} /></Field>
            <Field label="Currency"><select name="currency" className={select} defaultValue={plan?.currency ?? "USD"}>{(plan ? [plan.currency] : ["USD", "EUR", "INR"]).map(code => <option key={code}>{code}</option>)}</select></Field>
          </div>
          <p className={muted}>This workflow uses neither allowance. A limit never grants permission to buy anything.</p>
        </details>
        {problem && <p role="alert" className="text-destructive">{problem}</p>}
        <div className={footer}><Button type="submit" disabled={!connected || !data.available}>{checking ? "Checking folder…" : "Review schedule"}<ChevronRightIcon /></Button></div>
      </fieldset>
    </form>
    {preview && <>
      <div className="rounded-xl border bg-muted/30 p-4">
        <h4 className="mb-3 border-b pb-3 font-semibold [overflow-wrap:anywhere]">{preview.policy.purpose}</h4>
        <Scope spec={preview.policy} now={now} zone={preview.zone} computer={data.computer} used={plan?.started} />
      </div>
      {plan && <p className={muted}>Saving cancels the current draft and any unsent approval. A message already dispatched cannot be recalled.</p>}
      <div className={footer}>
        <Button variant="ghost" onClick={() => setPreview(undefined)}>Edit</Button>
        <ActionButton disabled={!data.available} action={async () => {
          // Leave the editor before its own version change reaches the list.
          const id = await save({ key, ...(plan ? { id: plan._id, version: plan.version } : {}), ...preview, now },
            plan ? { onWritten: () => saved(plan._id) } : undefined);
          if (!plan) saved(id);
        }}><CheckIcon />{plan ? "Save changes" : "Enable weekly drafts"}</ActionButton>
      </div>
    </>}
  </>;
}

function ReviewDraft({ run, zone, available }: { run: Run; zone: string; available: boolean }) {
  const { dashboardKey: key } = useSession();
  const edit = useMutation(api.autopilot.editDraft);
  const decide = useMutation(api.autopilot.decide);
  const [body, setBody] = useState(run.body ?? "");
  const edited = body !== run.body;
  const args = { key, runId: run._id, revision: run.revision };
  const answer = async (choice: "approve" | "decline") => {
    if (!await decide({ ...args, choice })) throw changed();
  };
  return <section aria-label="Review draft" className="grid min-w-0 gap-3 rounded-xl border bg-background p-4">
    <div className="flex flex-wrap items-center gap-2"><FileTextIcon className="size-4" /><h4 className="font-semibold">Review draft</h4>
      <span className={muted}>Revision {run.revision} · {run.deadline && `Expires ${stamp(run.deadline, zone)}`}</span></div>
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px] [overflow-wrap:anywhere]">
      <dt className="text-muted-foreground">From</dt><dd>Gmail · {run.mailAccount}</dd>
      <dt className="text-muted-foreground">To</dt><dd className="font-medium">{run.recipient}</dd>
      <dt className="text-muted-foreground">Subject</dt><dd>{run.subject}</dd>
    </dl>
    <Textarea aria-label="Email body" value={body} onChange={e => setBody(e.target.value)} maxLength={6000}
      className="min-h-44 resize-y bg-transparent px-3 py-2.5 leading-6 [field-sizing:content]" />
    <p className={muted}>Check the names and event titles for private details. Only the plain text shown here will be sent. No attachments, copies or signature.</p>
    <div className="flex flex-wrap gap-2">
      <ActionButton variant="ghost" disabled={!available} action={() => answer("decline")}>Discard draft</ActionButton>
      {edited ? <>
        <Button variant="ghost" className="ml-auto" onClick={() => setBody(run.body ?? "")}>Undo edits</Button>
        <ActionButton disabled={!body.trim() || !available} action={async () => {
          if (!await edit({ ...args, body })) throw changed();
        }}>Save draft</ActionButton>
      </> : <ActionButton className="ml-auto" disabled={!available} action={() => answer("approve")}><MailIcon />Approve and send once</ActionButton>}
    </div>
  </section>;
}

function History({ item }: { item: Item }) {
  const { totals, runs, plan } = item;
  const { zone, currency } = plan;
  return <section className="grid gap-2">
    <h4 className="font-medium">Recent activity</h4>
    <div className="rounded-lg bg-muted/50 px-3 py-2 text-[13px] tabular-nums">
      <span className="font-medium">This month</span> · {totals.tokens.toLocaleString()} / {plan.maxTokens.toLocaleString()} tokens · {amount(totals.minor, currency)} of {amount(plan.maxSpend, currency)}
      {(totals.heldMinor > 0 || totals.heldTokens > 0) && <div>Reserved · {totals.heldTokens} tokens and {amount(totals.heldMinor, currency)}</div>}
    </div>
    {!runs.length && <p className={muted}>No runs yet.</p>}
    {runs.map(run => <details key={run._id} className="group min-w-0 border-b pb-2 last:border-0">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-[13px]">
        <ChevronRightIcon className="size-3.5 shrink-0 group-open:rotate-90" />
        <span>{stamp(run.due, zone)}</span>
        <span className="ml-auto text-right font-medium">{LABELS[run.state]}</span>
      </summary>
      <div className="mt-2 ml-5 grid gap-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
        <span>Policy v{run.version} · {run.mailAccount} → {run.recipient}</span>
        <span>{run.usage.runs} run · {run.usage.tokens} tokens · {amount(run.usage.minor, run.usage.currency)} used</span>
        <ol className="mt-1 grid gap-1.5 border-l pl-3">
          {run.history.map(({ event, at }, index) => <li key={index}><time>{stamp(at, zone)}</time> · <span className="text-foreground">{event}</span></li>)}
        </ol>
      </div>
    </details>)}
  </section>;
}

function Details({ data, item, edit, back }: { data: View; item: Item; edit: () => void; back: () => void }) {
  const { dashboardKey: key } = useSession();
  const control = useMutation(api.autopilot.control);
  const { plan, current, runs } = item;
  const active = plan.status === "active";
  const open = active || plan.status === "paused";
  const latest = runs[0];
  const act = async (action: "resume" | "skip" | "stop" | "pause" | "revoke") => {
    if (!await control({ key, id: plan._id, version: plan.version, due: plan.nextAt, action })) throw changed();
  };
  return <>
    <div className="flex items-start gap-2">
      <Button variant="ghost" size="icon-sm" aria-label="All weekly updates" onClick={back}><ArrowLeftIcon /></Button>
      <div className="min-w-0 flex-1">
        <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{plan.purpose}</h3>
        <p className={muted}><span className="capitalize">{plan.status}</span> · Policy v{plan.version} · {plan.started} / {plan.maxRuns} runs</p>
        <p className={muted}>{active && plan.nextAt ? `Next draft ${stamp(plan.nextAt, plan.zone)} · ${plan.zone}` : open && !active ? "No new drafts while paused" : ""}</p>
      </div>
      {open && <Button variant="outline" size="sm" onClick={edit}>Edit</Button>}
    </div>
    {current?.state === "review" ? <ReviewDraft key={current._id + current.revision} run={current} zone={plan.zone} available={data.available} /> :
      (current || latest) && <output className="rounded-lg border p-3 text-[13px] [overflow-wrap:anywhere]">
        {(current ?? latest).history.at(-1)?.event}
      </output>}
    {open && <div className="flex flex-wrap items-center gap-1.5">
      <ActionButton variant="outline" size="sm" disabled={!active && !data.available} action={() => act(active ? "pause" : "resume")}>{active ? "Pause" : "Resume"}</ActionButton>
      {active && plan.nextAt && <ActionButton variant="outline" size="sm" action={() => act("skip")}>Skip next run</ActionButton>}
      <ActionButton variant="ghost" size="sm" action={() => act("stop")}
        confirm={{ title: "Stop this schedule?", body: "This cancels any unsent draft and ends the schedule permanently. Use Pause if you want to resume later.", label: "Stop schedule" }}>Stop schedule</ActionButton>
      <ActionButton variant="ghost" size="sm" className="text-destructive" action={() => act("revoke")}
        confirm={{ title: "Revoke access for this schedule?", body: "This permanently ends the schedule and cancels any unsent draft. Your connected accounts stay available elsewhere.", label: "Revoke access" }}>Revoke access</ActionButton>
      <p className={muted}>Pause cancels the current draft. Stop and revoke end this schedule. A dispatched message cannot be recalled.</p>
    </div>}
    <details className="group min-w-0 rounded-xl border p-3">
      <summary className="flex cursor-pointer list-none items-center gap-2 font-medium"><ShieldCheckIcon className="size-4" />{open ? "Permissions and limits" : "Previous permissions"}<ChevronDownIcon className="ml-auto size-4 group-open:rotate-180" /></summary>
      <div className="pt-3"><Scope spec={plan} zone={plan.zone} computer={data.computer} used={plan.started} /></div>
    </details>
    <History item={item} />
  </>;
}

export default function WeeklyUpdates({ onClose }: { onClose: () => void }) {
  const { dashboardKey: key } = useSession();
  const data = useQuery(api.autopilot.list, { key });
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="gap-4 overflow-x-hidden p-5 sm:max-w-[39rem] sm:p-6">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><CalendarClockIcon className="size-5" />Weekly updates</DialogTitle>
        <DialogDescription className="sr-only">Prepare, review and control weekly client emails on this computer.</DialogDescription>
      </DialogHeader>
      {!data ? <p className={muted}>Loading schedules…</p> : <Panel data={data} />}
    </DialogContent>
  </Dialog>;
}

function Panel({ data }: { data: View }) {
  // Pin the open schedule. Another draft appearing, or this decision
  // completing, must not move a different recipient under the same button.
  const [page, setPage] = useState<{ id?: Id<"autopilots">; mode: "setup" | "detail" | "list"; version?: number }>(() => {
    const ready = data.items.find(item => item.current?.state === "review");
    return ready ? { mode: "detail", id: ready.plan._id } : { mode: "list" };
  });
  const selected = data.items.find(item => item.plan._id === page.id);
  const detail = (id: Id<"autopilots">) => setPage({ id, mode: "detail" });
  const list = () => setPage({ mode: "list" });
  const hold = !data.available && <output className="rounded-lg bg-muted p-3 text-sm">
    Preparation and sending are on hold. Use the main computer while Perry is running.
  </output>;
  if (page.mode === "setup" || !data.items.length) {
    if (page.id && (!selected || selected.plan.version !== page.version)) {
      return <div>The schedule changed. <Button variant="outline" onClick={list}>See current schedules</Button></div>;
    }
    const back = selected ? () => detail(selected.plan._id) : data.items.length ? list : undefined;
    return <>{hold}<Setup data={data} item={selected} saved={detail} back={back} /></>;
  }
  if (selected) {
    const edit = () => setPage({ id: selected.plan._id, version: selected.plan.version, mode: "setup" });
    return <>{hold}<Details data={data} item={selected} back={list} edit={edit} /></>;
  }
  return <div className="grid gap-2">
    {hold}
    <div className="mb-1 flex items-center justify-between gap-2">
      <h3 className="font-medium">On {data.computer}</h3>
      <Button size="sm" onClick={() => setPage({ mode: "setup" })}><PlusIcon />New schedule</Button>
    </div>
    {data.items.map(({ plan, current }) => <button key={plan._id} className="flex min-w-0 items-center gap-3 rounded-lg border p-3 text-left hover:bg-accent" onClick={() => detail(plan._id)}>
      <span className="grid min-w-0 flex-1"><span className="truncate font-medium">{plan.purpose}</span>
        <span className={muted + " truncate"}>{plan.recipient} · {times(plan)}</span></span>
      <span className="text-[13px] capitalize">{current ? LABELS[current.state] : plan.status}</span>
      <ChevronRightIcon className="size-4" />
    </button>)}
  </div>;
}
