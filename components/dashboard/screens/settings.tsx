"use client";

import { useTheme } from "next-themes";
import { ChevronRightIcon, ExternalLinkIcon, LockIcon, MonitorIcon, MoonIcon, MoreHorizontalIcon, RefreshCwIcon, ShieldAlertIcon, ShieldCheckIcon, SmartphoneIcon, SunIcon, UserIcon } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { EngineUpdating, EngineView } from "@/convex/engines";
import { ACCESS_HINTS, ACCESS_LABELS, ACCESSES, type Access } from "@/convex/lib/commands";
import { SIGN_IN_LABELS, type EngineKind, type EngineUpdate, type LoginInteraction } from "@/convex/lib/engines";
import type { NoticeClass } from "@/convex/lib/notices";
import type { PetCorner, PetPower, PetTheme } from "@/convex/pet";
import type { SecretName } from "@/convex/secrets";
import { ExportData, Knowledge } from "./knowledge";
import type { SettingsSection } from "@/lib/settings";
import { ago, errorText, useNow } from "@/lib/format";
import { DEVICE_REFUSAL, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import Link from "next/link";
import { TimePicker } from "@/components/ui/time-picker";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ACCESS_ICONS } from "../access-icons";
import { PetControl } from "../pet-control";
import { MeetingSettings } from "./meeting-settings";
import { PetDevices } from "../pet-devices";
import { Devices } from "../devices";
import { Shortcuts } from "../shortcuts";
import { Updates } from "../updates";
import { Activity } from "./activity";
import { ApprovalRules, Computers, RecentRequests } from "./computer";
import { SyncDevices } from "../sync-devices";
import { YourAssistant } from "./memory";
import { EvenPaceKey, Note, PerryUsed, PlanLeft, planNote, PlansRead, usedText, usePlans } from "./usage";
import { evenLeft, FRESH_MS } from "@/convex/lib/usage";
import type { EngineOverview } from "@/convex/usage";
import { ProviderIcon } from "../provider-icon";
import { DefaultEngine, GuestEngine, isConnected } from "./engine-default";
import { dashboardAnalyticsAllowed, setDashboardAnalyticsConsent } from "@/lib/analytics";
import { ActionButton, attempt, CodeDisplay, CommandLine, EmptyState, InfoTip, List, ListSkeleton, SecretInput, Section, SettingRow, SettingRows, StatusBadge } from "../common";
import { Internet } from "./internet";
import { YourRhythm } from "./rhythm";
import { ChatRetention } from "../chat-retention";
import { Writing } from "./writing";

/**
 * What each section of Settings holds (lib/settings.ts names them and puts
 * them in groups). Each key sits beside what it unlocks. People has pages of its own (people.tsx).
 */
const SECTIONS: Record<Exclude<SettingsSection, "people">, () => ReactNode> = {
  general: () => <><YourAssistant /><Preferences /><Updates /><ExportData /></>,
  privacy: () => <Section title="Privacy"><SettingRows><Screenshots /><Privacy /></SettingRows></Section>,
  knowledge: Knowledge,
  engines: () => <EnginesSection />,
  devices: () => <DevicesSection />,
  access: () => <><NewChatAccess /><DesktopCountdown /><ApprovalRules /><RecentRequests /></>,
  chats: () => <><FollowUpSettings /><ChatRetention /></>,
  meetings: () => <MeetingSettings groqKey={<KeyRow name="GROQ_API_KEY" className="mt-3 border-t" />} />,
  writing: () => <Writing />,
  notifications: () => <Manners />,
  rhythm: () => <YourRhythm />,
  telegram: () => <Telegram />,
  whatsapp: () => <WhatsApp />,
  "desktop-pet": () => <><DesktopPet /><PetVoice /><Shortcuts /></>,
  composio: () => (
    <Section title="Composio" description="Perry connects Gmail, Calendar, Slack and your other apps through Composio. Saving or clearing the key starts the connections over."
      actions={<Button variant="outline" size="sm" nativeButton={false} render={<Link href="/apps/connectors" />}>Manage apps</Button>}>
      <KeyRow name="COMPOSIO_API_KEY" className="pt-0" />
    </Section>
  ),
  activity: () => <Activity />,
  internet: () => <Internet />,
  logins: () => <Logins />,
  security: () => <Security />,
};

/** One section of Settings, inside the page and its nav (settings-shell.tsx). */
export function SettingsSectionScreen({ section }: { section: keyof typeof SECTIONS }) {
  const Content = SECTIONS[section];
  return <Content />;
}

/**
 * Settings → Engines: the default, each engine with what is left of its plan, and what Perry used. Shown once all of it is in (the
 * client keeps each answer, so the parts read it at once): each part arriving on its own would push the next down.
 */
function EnginesSection() {
  const { dashboardKey } = useSession();
  const computers = useQuery(api.engines.list, { key: dashboardKey });
  const current = useQuery(api.dashboard.getDefaultEngine, { key: dashboardKey });
  const guest = useQuery(api.dashboard.getGuestEngine, { key: dashboardKey });
  const { value: plans, unavailable } = usePlans();
  if (computers === undefined || current === undefined || guest === undefined || (plans === undefined && !unavailable)) {
    // Not a Section: a search jump (?find=Engines) would mark this and lose it when the real one mounts.
    return <div aria-busy data-section-loading><ListSkeleton rows={4} /></div>;
  }
  return <><DefaultEngine /><GuestEngine /><Engines /><PerryUsed /></>;
}

/** Start the network checks alongside the device list. Wait for the lists before placing the Sync jump target. */
function DevicesSection() {
  const { dashboardKey } = useSession();
  const devices = useQuery(api.devices.list, { key: dashboardKey });
  const compute = useQuery(api.dashboard.getCompute, { key: dashboardKey });
  const sync = useQuery(api.sync.status, { key: dashboardKey });
  const loading = devices === undefined || compute === undefined || sync === undefined;
  return <><Devices />{loading ? <div aria-busy data-section-loading><ListSkeleton rows={4} /></div> : <><Computers /><SyncDevices /></>}</>;
}

/**
 * Perry thinks with a coding agent on a connected computer, signed in with the
 * owner's own subscription: each computer's engines, signing them in and out,
 * and what is left of each plan as that computer read it (convex/usage.ts), since
 * two may be signed in to two accounts. The Gemini API key, Antigravity's way in, is entered here too.
 */
function Engines() {
  const { dashboardKey } = useSession();
  const computers = useQuery(api.engines.list, { key: dashboardKey });
  const current = useQuery(api.dashboard.getDefaultEngine, { key: dashboardKey });
  const { value: plans } = usePlans();
  const now = useNow(30_000);
  // Settings waits for them before it shows this (EnginesSection).
  if (computers === undefined) return null;
  const none = !computers.some((computer) => computer.engines.some(isConnected));
  // A default that can't answer anywhere now stays in sight, with the way to put it right.
  const broken = current && !computers.some((computer) => computer.online && computer.engines.some((engine) => engine.kind === current && isConnected(engine))) ? current : undefined;
  // Only the limits on show: a reading outlives signing its engine out.
  const readings = computers.flatMap((computer) => computer.engines.filter((engine) => engine.signedIn).flatMap((engine) => plans?.engines.find((plan) => plan.kind === engine.kind)?.readings[computer.id] ?? []));
  const paced = readings.some(({ limits }) => limits && now - limits.at < FRESH_MS && limits.windows.some((window) => evenLeft(window, now) !== undefined));

  return (
    <section aria-label="Engines" className="mt-6 scroll-mt-16 rounded-sm outline-offset-8 outline-primary/50 data-found:outline-2">
      {computers.length === 0 && <EmptyState title="No computer connected">Open the Perry app on the computer he should work on.</EmptyState>}
      <div className="space-y-8">
        {computers.map((computer, index) => (
          <div key={computer.id} aria-label={computer.name} role="group">
            <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold">{computer.name}</h2>
                {!computer.online && <StatusBadge>Off</StatusBadge>}
              </div>
              {plans && <div className="flex items-center gap-4">{index === 0 && paced && <EvenPaceKey />}<PlansRead overview={plans} runnerId={computer.id} signedIn={computer.engines.filter((engine) => engine.signedIn).map((engine) => engine.kind)} refresh={index === 0} now={now} /></div>}
            </div>
            {computer.online && computer.engines.length === 0 && <Waiting>Checking its engines…</Waiting>}
            <ComputerEngines name={computer.name} engines={computer.engines} broken={broken} none={none}
              row={(engine) => <EngineRow runnerId={computer.id} computer={computer.name} online={computer.online} engine={engine} plan={plans?.engines.find((plan) => plan.kind === engine.kind)} now={now} />} />
          </div>
        ))}
      </div>
      <KeyRow name="GEMINI_API_KEY" className="mt-6" />
    </section>
  );
}

/** Being signed in or out, installed or updated right now. */
const inProgress = ({ request, updating }: EngineView) => request?.status === "queued" || request?.status === "running"
  || updating?.status === "queued" || updating?.status === "waiting" || updating?.status === "running";

/**
 * A computer's engines: those signed in, then the rest behind "Show more engines". With none signed in on any computer
 * (`none`) they all show. A row keeps its place while the owner works on it: signed out, it stays among the first, and
 * signed in from the rest, it joins the first only once those are folded away again.
 */
function ComputerEngines({ name, engines, broken, none, row }: {
  name: string; engines: EngineView[]; broken?: EngineKind; none: boolean; row: (engine: EngineView) => ReactNode;
}) {
  // Settled once its engines are known, so signing the first one in doesn't fold the others.
  const [open, setOpen] = useState<boolean | "whole">();
  const [first, setFirst] = useState<EngineKind[]>([]);
  if (engines.length && open === undefined) setOpen(none && "whole");
  const joining = engines.filter((engine) => !first.includes(engine.kind) && (engine.signedIn || engine.kind === broken || inProgress(engine))).map((engine) => engine.kind);
  if (joining.length && !open) setFirst([...first, ...joining]);
  const top = engines.filter((engine) => first.includes(engine.kind));
  const rest = engines.filter((engine) => !first.includes(engine.kind));
  const list = (shown: EngineView[], label: string) => <ul aria-label={label} className="mt-1 space-y-2">{shown.map((engine) => <li key={engine.kind} className="rounded-xl border bg-card px-3.5 py-3 sm:px-4">{row(engine)}</li>)}</ul>;
  if (!top.length && open === "whole") return list(rest, `Engines on ${name}`);
  return (
    <>
      {top.length > 0 && list(top, `Engines on ${name}`)}
      {rest.length > 0 && (
        <Collapsible open={Boolean(open)} onOpenChange={setOpen}>
          <CollapsibleTrigger className="group flex min-h-11 w-full cursor-pointer items-center gap-1.5 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
            <ChevronRightIcon className="size-4 transition-transform group-data-panel-open:rotate-90" aria-hidden />
            {open ? "Show fewer engines" : `Show ${rest.length} ${top.length ? "more " : ""}${rest.length === 1 ? "engine" : "engines"}`}
          </CollapsibleTrigger>
          <CollapsibleContent>{list(rest, `More engines on ${name}`)}</CollapsibleContent>
        </Collapsible>
      )}
    </>
  );
}

/**
 * One engine on one computer, by its logo: its account and, in Settings, what is left of its plan, with signing in,
 * installing or updating beside it and the rest in its menu. Signed in is the usual state, so only trouble is named.
 * The welcome page shows it too.
 */
export function EngineRow({ runnerId, computer, online, engine, plan, now }: {
  runnerId: Id<"runners">; computer: string; online: boolean; engine: EngineView; plan?: EngineOverview; now?: number;
}) {
  const { dashboardKey } = useSession();
  const requestAuth = useMutation(api.engines.requestAuth);
  const requestUpdate = useMutation(api.engineUpdates.request);
  const requestInstall = useMutation(api.engineUpdates.install);
  const request = engine.request;
  const updating = engine.updating;
  const updatingNow = updating?.status === "queued" || updating?.status === "waiting" || updating?.status === "running";
  const pending = request?.status === "queued" || request?.status === "running";
  // Too old for Perry: it is updated before it is signed in.
  const outdated = engine.update?.need === "required";
  // Not on that computer: Perry installs it there himself, into his own folder (runner/versions.ts, installPlan). One too old to start is there, and is updated.
  const installable = online && !engine.installed && !outdated && Boolean(engine.installable);
  const installFailed = installable && updating?.install && updating.status === "error";
  // A newer one to update to: Update sits in the header, and what else there is to say beneath.
  const offer = online && engine.update && !updatingNow && !installFailed ? engine.update : undefined;
  // How the last try went, while it is still this version to update from.
  const tried = offer && updating?.from === offer.version ? updating : undefined;
  const elevate = tried?.status === "elevate" && tried.command ? tried.command : undefined;
  // A provider account or key is connected. OpenCode's free models answer without one.
  const connected = Boolean(engine.auth.type || engine.auth.label);
  const ready = online && engine.installed && !pending;
  const usage = plan?.readings[runnerId];
  // It was in use here: its plan has been read, or Perry ran on it.
  const known = Boolean(usage || plan?.ranOn.includes(runnerId));
  const account = engine.signedIn && connected ? `${engine.auth.label ?? "Signed in"}${engine.auth.plan ? ` ${engine.auth.plan[0].toUpperCase()}${engine.auth.plan.slice(1)}` : ""}`
    : engine.signedIn ? "Free models" : engine.auth.type ? `Using ${engine.auth.label ?? engine.auth.type}` : undefined;
  // In Settings the computer's own heading says it is off; the welcome page, which passes no time, has none.
  const trouble = !online && now === undefined ? `${computer} is off` : outdated ? "Update required"
    : !engine.installed ? installable ? "Not installed" : online ? "Can't start on this computer" : undefined
    : !engine.signedIn && known ? "Signed out" : undefined;
  const limits = plan && now !== undefined && engine.signedIn && (connected || usage?.hit) ? planNote(plan, usage, online, now) : null;
  const interaction = request?.status === "running" ? request.interaction : undefined;
  const ask = (kind: "login" | "logout", method?: string) => requestAuth({ key: dashboardKey, runnerId, engine: engine.kind, kind, ...(method ? { method } : {}) });
  // Antigravity is experimental: a Gemini API key is the way in, and Google's own sign-in comes with Google's warning.
  const experimental = engine.kind === "antigravity";
  const methods = engine.methods?.length ? engine.methods : [{ id: undefined, label: SIGN_IN_LABELS[engine.kind] }];
  const facts = [engine.signedIn && engine.auth.email, engine.version && `Version ${engine.version}`, plan && plan.week.turns > 0 && `Perry used this week: ${usedText(plan.week)}`, plan?.note].filter((fact): fact is string => Boolean(fact));
  return (
    <div aria-label={`${engine.label} on ${computer}`} data-find={`${engine.label} on ${computer}`} className="scroll-mt-16 rounded-sm outline-offset-8 outline-primary/50 data-found:outline-2">
      <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2">
        <span className="grid size-8 shrink-0 place-items-center rounded-md border bg-background" aria-hidden>
          <ProviderIcon engine={engine.kind} className="size-[18px]" />
        </span>
        <div className="min-w-32 flex-1">
          <p className="text-sm font-medium">{engine.label}</p>
          {(trouble || account || limits || experimental || (offer && !outdated)) && (
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground" data-engine-state>
              {experimental && <span>Experimental</span>}
              {trouble && (known || outdated || !online ? <Note tone="warning">{trouble}</Note> : <span>{trouble}</span>)}
              {offer && !outdated && <span className="font-medium text-foreground">Update available</span>}
              {account && <span>{account}</span>}
              {limits && <span>{limits}</span>}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {offer && !elevate && <ActionButton size="sm" variant={outdated ? "default" : "outline"} action={() => requestUpdate({ key: dashboardKey, runnerId, engine: engine.kind })}>{tried?.status === "error" ? "Try again" : <>Update<span className="sr-only"> {engine.label}</span></>}</ActionButton>}
          {installable && !updatingNow
            ? <ActionButton size="sm" variant={installFailed || known ? "default" : "outline"} action={() => requestInstall({ key: dashboardKey, runnerId, engine: engine.kind })}>{installFailed ? "Try again" : <>Install<span className="sr-only"> {engine.label}</span></>}</ActionButton>
            // Signing in shows only when it can happen. An engine that answers without an account has it in its menu.
            : !ready || outdated || engine.signedIn ? null
            : experimental
              ? (
                <>
                  <ActionButton size="sm" variant="outline" action={() => ask("login", "gemini-api-key")}>Use Gemini API key</ActionButton>
                  <ActionButton variant="outline" size="sm" action={() => ask("login", "oauth-personal")}
                    confirm={{ title: "Sign in with Google? (Experimental)", body: <GoogleWarning />, label: "Sign in anyway" }}>{SIGN_IN_LABELS[engine.kind]}</ActionButton>
                </>
              )
              : methods.map((method, index) => <ActionButton key={method.id ?? "only"} variant={index || plan && !known ? "outline" : "default"} size="sm" action={() => ask("login", method.id)}>{method.label}</ActionButton>)}
          {engine.installed && (engine.signedIn || facts.length > 0) && (
            <EngineMenu label={engine.label} computer={computer} facts={facts}
              signIn={ready && !outdated && engine.signedIn && !connected ? methods.map((method) => ({ label: method.label, run: () => ask("login", method.id) })) : []}
              // Signing Claude Code out would sign the owner out in their terminal too, so the runner refuses to (runner/engines/claude.ts).
              signOut={engine.signedIn && connected && engine.kind !== "claude" ? { disabled: !ready, run: () => ask("logout") } : undefined} />
          )}
        </div>
      </div>
      <div className="sm:pl-11">
        {engine.message && !installable && <p className="mt-0.5 text-sm text-pretty text-muted-foreground">{engine.message}</p>}
        {experimental && !engine.signedIn && (
          <p className="mt-2 text-xs text-pretty text-muted-foreground">
            Google may suspend accounts that sign in this way. A Gemini API key is safer. <a className="link" href="https://antigravity.google/docs/faq/" target="_blank" rel="noopener noreferrer">Google&apos;s FAQ</a>
          </p>
        )}
        {updatingNow
          ? <UpdateProgress engine={engine.label} computer={computer} updating={updating} />
          : installFailed
            ? (
              <div className="mt-2 rounded-lg bg-destructive/5 px-3 py-2" role="alert" data-engine-update="error">
                <p className="text-sm font-medium text-destructive">{engine.label} didn&apos;t install</p>
                {/* Why, as the runner read it from what the install printed (runner/update-errors.ts). */}
                <p className="mt-0.5 text-xs text-pretty text-muted-foreground">{updating.error || "Check the computer's internet, then try again."}</p>
                {updating.output && <Folded label="Technical details"><Printed output={updating.output} /></Folded>}
              </div>
            )
          : offer && <UpdateSteps engine={engine.label} update={offer} tried={tried} elevate={elevate} />}
        {updating?.status === "done" && <Updated engine={engine.label} updating={updating} />}
        {/* Not installed, its CLI's own "not found" says nothing the Install button doesn't. */}
        {engine.error && !installable && <p className="mt-2 text-sm text-destructive">{engine.error}</p>}
        {request?.status === "queued" && <Waiting>Waiting for the computer to pick this up…</Waiting>}
        {request?.status === "running" && request.kind === "logout" && <Waiting>Signing out…</Waiting>}
        {request?.status === "running" && request.kind === "login" && !interaction && <Waiting>Starting sign-in…</Waiting>}
        {interaction && <LoginSteps engine={engine.label} interaction={interaction} />}
        {request?.status === "error" && request.error && (request.kind === "logout"
          ? <p className="mt-2 text-sm text-pretty text-destructive">Sign-out didn&apos;t finish: {request.error}.</p>
          : <p className="mt-2 text-sm text-pretty text-destructive">Didn&apos;t finish: {request.error?.replace(/\.+$/, "")}. Try again.</p>)}
        {plan && now !== undefined && engine.signedIn && connected && <PlanLeft engine={plan} usage={usage} now={now} />}
      </div>
    </div>
  );
}

/** What is worth knowing about an engine but not worth a line, and signing it out. */
function EngineMenu({ label, computer, facts, signIn, signOut }: {
  label: string; computer: string; facts: string[]; signIn: Array<{ label: string; run: () => Promise<unknown> }>; signOut?: { disabled: boolean; run: () => Promise<unknown> };
}) {
  const [asking, setAsking] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // Signed out meanwhile, the question is over: it doesn't come back by itself with the next sign-in.
  if (asking && !signOut) setAsking(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button ref={trigger} variant="ghost" size="icon-sm" className="relative touch-manipulation text-muted-foreground before:absolute before:-inset-1.5" aria-label={`More for ${label} on ${computer}`} />}><MoreHorizontalIcon /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto max-w-72">
          <DropdownMenuGroup>
            {facts.length > 0 && <DropdownMenuLabel className="grid gap-1 font-normal text-pretty">{facts.map((fact) => <span key={fact} className="[overflow-wrap:anywhere]">{fact}</span>)}</DropdownMenuLabel>}
            {signIn.map((way) => <DropdownMenuItem key={way.label} className="min-h-11 sm:min-h-8" onClick={() => void attempt(way.run)}>{way.label}</DropdownMenuItem>)}
            {signOut && <DropdownMenuItem variant="destructive" className="min-h-11 sm:min-h-8" disabled={signOut.disabled} onClick={() => setAsking(true)}>Sign out…</DropdownMenuItem>}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {signOut && (
        <AlertDialog open={asking} onOpenChange={setAsking}>
          <AlertDialogContent size="sm" finalFocus={trigger}>
            <AlertDialogHeader>
              <AlertDialogTitle>Sign out of {label} on {computer}?</AlertDialogTitle>
              <AlertDialogDescription>Perry can&apos;t use {label} on this computer until you sign in again.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => { setAsking(false); void attempt(signOut.run); }}>Sign out</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

/**
 * What an engine's update needs said beside the Update button in its header. Too old for Perry, it takes no new
 * replies until it is updated; otherwise it is only a newer release. Update has that computer's Perry run the
 * command (convex/engineUpdates.ts); the command is folded away here, for the owner who would rather run it there,
 * and Perry notices that by himself too. One that needs admin rights Perry leaves to the owner, with the command in
 * plain sight; one that failed says what it printed.
 */
function UpdateSteps({ engine, update, tried, elevate }: { engine: string; update: EngineUpdate; tried?: EngineUpdating; elevate?: string }) {
  const required = update.need === "required";
  const failed = tried?.status === "error";
  return (
    <div className="mt-2" role={required || failed ? "alert" : elevate ? "status" : undefined} data-engine-update={tried?.status ?? "none"}>
      {required && <p className="text-sm text-pretty text-destructive">Update {engine} to keep using it. Perry needs {update.minimum} or newer.</p>}
      {elevate && <p className="text-sm text-pretty text-muted-foreground">Needs administrator rights. Run this in a terminal as administrator:</p>}
      {/* Why, as the runner read it from what the update printed (runner/update-errors.ts). */}
      {failed && <p className="text-sm text-pretty text-destructive">{tried?.error || "The update couldn’t be installed. Try again."}</p>}
      {(failed || elevate) && tried?.output && <Folded label="Technical details"><Printed output={tried.output} /></Folded>}
      {elevate
        ? <div className="mt-2 max-w-md"><CommandLine>{elevate}</CommandLine></div>
        : (
          <Folded label="Update manually">
            <div className="max-w-md"><CommandLine>{update.command}</CommandLine></div>
          </Folded>
        )}
    </div>
  );
}

/** An update on its way: asked for, waiting for that engine's replies to end, or running, with the last of what it prints. */
function UpdateProgress({ engine, computer, updating }: { engine: string; computer: string; updating: EngineUpdating }) {
  const output = updating.output?.trim() ?? "";
  return (
    <div className="mt-2 rounded-lg bg-muted/50 px-3 py-2" role="status" data-engine-update={updating.status}>
      <p className="flex items-center gap-2 text-sm font-medium"><Spinner className="size-3.5" />{updating.install ? `Installing ${engine}…` : updating.status === "waiting" ? "Update waiting" : `Updating ${engine}…`}</p>
      {updating.status !== "running" && (
        <p className="mt-0.5 text-sm text-pretty text-muted-foreground">
          {updating.status === "queued" ? (updating.install ? "Preparing the download…" : "Preparing the update…")
            : updating.waitingFor
              ? "Starts when current replies finish."
              : "Getting ready…"}
        </p>
      )}
      {updating.status === "running" && output && <Folded label="Technical details"><Printed output={output} /></Folded>}
    </div>
  );
}

/** An update that worked, for a while after it did. */
function Updated({ engine, updating }: { engine: string; updating: EngineUpdating }) {
  const now = useNow();
  if (!updating.finishedAt || now - updating.finishedAt > 30 * 60_000) return null;
  const at = ago(updating.finishedAt, now);
  return (
    <div className="mt-2" data-engine-update="done">
      <p className="text-sm text-muted-foreground" role="status">{updating.install ? "Installed" : "Updated"} {engine} {at === "now" ? "just now" : at}.</p>
    </div>
  );
}

/** Something more, folded away behind a quiet line until it is asked for. */
function Folded({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Collapsible className="mt-2">
      <CollapsibleTrigger className="group flex cursor-pointer items-center gap-1 rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
        <ChevronRightIcon className="size-3.5 transition-transform group-data-panel-open:rotate-90" aria-hidden />{label}
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** What an update printed. */
function Printed({ output }: { output: string }) {
  return (
    <ScrollArea className="border-l-2 border-muted" viewportClassName="max-h-64">
      <pre className="py-1 pr-3 pl-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{output}</pre>
    </ScrollArea>
  );
}

/** What the owner does to finish signing in: a code to enter, a page to open, or a command to run on the computer. */
function LoginSteps({ engine, interaction }: { engine: string; interaction: LoginInteraction }) {
  return (
    <div className="mt-2 rounded-lg bg-muted/50 px-3 py-2.5" role="status">
      <p className="text-sm font-medium">Finish signing in</p>
      {interaction.type === "deviceCode" && (
        <>
          <p className="mt-0.5 text-sm text-muted-foreground">Enter this code on the sign-in page.</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <CodeDisplay>{interaction.userCode}</CodeDisplay>
            <Button size="sm" render={<a href={interaction.verificationUrl} target="_blank" rel="noopener noreferrer" />}>Open sign-in page<ExternalLinkIcon /></Button>
          </div>
        </>
      )}
      {interaction.type === "browser" && (
        <>
          <p className="mt-0.5 text-sm text-muted-foreground">Sign in to {engine} on the sign-in page.</p>
          <Button size="sm" className="mt-3" render={<a href={interaction.url} target="_blank" rel="noopener noreferrer" />}>Open sign-in page<ExternalLinkIcon /></Button>
        </>
      )}
      {interaction.type === "terminal" && (
        <>
          <p className="mt-0.5 text-sm text-muted-foreground">Run this in a terminal on that computer.</p>
          <div className="mt-3 max-w-md"><CommandLine>{interaction.command}</CommandLine></div>
        </>
      )}
      {interaction.type === "credentials" && <p className="mt-0.5 text-sm text-pretty text-muted-foreground">{interaction.message}</p>}
    </div>
  );
}

/** Google's own words on third-party access to Antigravity, from its FAQ. */
function GoogleWarning() {
  return (
    <span className="grid gap-2 text-pretty">
      <span>
        Google&apos;s <a className="link" href="https://antigravity.google/docs/faq/" target="_blank" rel="noopener noreferrer">Antigravity FAQ</a> says
        “Using third party software, tools, or services to access Antigravity is a violation of our Terms of Service … may be grounds for suspension or termination of your account.”
      </span>
      <span>Perry uses only Google&apos;s official server and never sees the sign-in, but Google may still count it as third-party access.</span>
    </span>
  );
}

function Waiting({ children }: { children: ReactNode }) {
  return <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground" role="status"><Spinner className="size-3" />{children}</p>;
}

/** A choice among a few, as cards you pick one of. */
function ChoiceCards<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T | undefined; disabled?: boolean;
  options: Array<{ value: T; title: string; body?: string; icon: ReactNode; warning?: boolean }>;
  onChange: (value: T) => void;
}) {
  return (
    <RadioGroup aria-label={label} value={value ?? null} disabled={disabled} onValueChange={(next) => onChange(next as T)} className="gap-2 sm:grid-cols-2">
      {options.map((option) => (
        <RadioGroupCard key={option.value} value={option.value} tone={option.warning ? "warning" : "default"}>
          <span className={cn("mt-0.5 shrink-0 [&>svg]:size-4", option.warning ? "text-warning" : "text-muted-foreground group-data-checked/radio-card:text-primary")}>{option.icon}</span>
          <span className="grid gap-0.5">
            <span className="text-sm font-medium">{option.title}</span>
            {option.body && <span className="text-sm text-pretty text-muted-foreground">{option.body}</span>}
          </span>
        </RadioGroupCard>
      ))}
    </RadioGroup>
  );
}

function FollowUpSettings() {
  const { dashboardKey: key } = useSession();
  const enabled = useQuery(api.suggestions.enabled, { key });
  const save = useMutation(api.suggestions.setEnabled);
  return <Section title="Prompt suggestions">
    <SettingRows>
      <SettingRow label="Suggest my next message" htmlFor="suggest-prompt"
        description="After each reply in your own chats, a quick model on the same engine can suggest one follow-up. This uses your plan. Press Tab to edit it or Esc to dismiss."
        control={<Switch id="suggest-prompt" aria-label="Suggest my next message" checked={enabled === true} disabled={enabled === undefined}
          onCheckedChange={on => void save({ key, enabled: on }).catch(cause => toast.error(errorText(cause)))} />} />
    </SettingRows>
  </Section>;
}

/** The access a new chat starts with. Each chat keeps its own after that; a schedule's chat starts supervised. */
function NewChatAccess() {
  const { dashboardKey } = useSession();
  const current = useQuery(api.dashboard.getDefaultAccess, { key: dashboardKey });
  const setDefault = useMutation(api.dashboard.setDefaultAccess).withOptimisticUpdate((store, args) => {
    store.setQuery(api.dashboard.getDefaultAccess, { key: args.key }, args.access);
  });
  const choose = (access: Access) => void setDefault({ key: dashboardKey, access })
    .then(() => toast.success(`New chats start on ${ACCESS_LABELS[access]}.`), (cause) => toast.error(errorText(cause)));
  const Icon = current ? ACCESS_ICONS[current] : ShieldCheckIcon;
  return (
    <Section title="Access for new chats" tip="What Perry may do without asking in a chat you start. Change any chat from its composer.">
      <Select modal={false} items={ACCESSES.map((mode) => ({ value: mode, label: ACCESS_LABELS[mode] }))} value={current ?? null} onValueChange={(value) => { if (value) choose(value as Access); }} disabled={current === undefined}>
        <SelectTrigger aria-label="Access for new chats" className={cn("w-56", current === "full" && "text-warning")}><Icon className="size-4" /><SelectValue /></SelectTrigger>
        <SelectContent className="w-56">
          {ACCESSES.map((mode) => {
            const ItemIcon = ACCESS_ICONS[mode];
            return (
              <SelectItem key={mode} value={mode}>
                <ItemIcon className={cn("size-4", mode === "full" && "text-warning")} />
                <span className="flex-1">{ACCESS_LABELS[mode]}</span>
                <InfoTip>{ACCESS_HINTS[mode]}</InfoTip>
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
    </Section>
  );
}

const COUNTDOWN_OPTIONS = Array.from({ length: 11 }, (_, seconds) => ({
  value: String(seconds), label: seconds === 0 ? "Off" : seconds === 1 ? "1 second" : `${seconds} seconds`,
}));

function DesktopCountdown() {
  const { dashboardKey: key } = useSession();
  const seconds = useQuery(api.screen.getCountdown, { key });
  const save = useMutation(api.screen.setCountdown).withOptimisticUpdate((store, args) => {
    store.setQuery(api.screen.getCountdown, { key: args.key }, args.seconds);
  });
  return <Section title="Desktop countdown">
    <SettingRow label="Time to cancel" tip="Before sensitive actions like sending a message or deleting files, the pet gives you time to cancel. This applies after any required approval, even in Full access."
      control={<Select modal={false} items={COUNTDOWN_OPTIONS} value={seconds === undefined ? null : String(seconds)} disabled={seconds === undefined}
        onValueChange={value => { if (value !== null) void save({ key, seconds: Number(value) }).catch(cause => toast.error(errorText(cause))); }}>
        <SelectTrigger aria-label="Time to cancel" className="w-36"><SelectValue placeholder="Loading…" /></SelectTrigger>
        <SelectContent>{COUNTDOWN_OPTIONS.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
      </Select>} />
  </Section>;
}

const ARCHIVE_AFTER = [
  { value: "30", label: "1 month" }, { value: "90", label: "3 months" }, { value: "180", label: "6 months" },
  { value: "365", label: "1 year" }, { value: "0", label: "Never" },
];

/** Brain's archive (archive.ts): how long a line goes unused before it leaves every chat for the archive. */
function BrainArchive() {
  const { dashboardKey } = useSession();
  const days = useQuery(api.archive.getSetting, { key: dashboardKey });
  const save = useMutation(api.archive.setSetting);
  return (
    <SettingRow label="Archive unused memories" tip="Deep search still finds them. Pinned memories and About me stay; a memory used again comes back."
      control={(
        <Select modal={false} items={ARCHIVE_AFTER} value={days === undefined ? null : String(days)} disabled={days === undefined}
          onValueChange={(value) => { if (!value) return; void save({ key: dashboardKey, days: Number(value) }).then(() => toast.success(value === "0" ? "Nothing is archived." : `Archived after ${ARCHIVE_AFTER.find((item) => item.value === value)?.label} unused.`), (cause) => toast.error(errorText(cause))); }}>
          <SelectTrigger aria-label="Archive after" className="min-h-11 w-40 sm:min-h-9"><SelectValue placeholder="Loading…" /></SelectTrigger>
          <SelectContent>{ARCHIVE_AFTER.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
      )} />
  );
}

const LIMITS = [
  { value: "none", label: "No limit" },
  ...[3, 5, 8, 12].map((n) => ({ value: String(n), label: `${n} a day` })),
];

/** Perry's own notices, each its own switch (convex/lib/notices.ts). None counts against the daily limit; a call holds all but the first. */
const NOTICE_SWITCHES = [
  { kind: "health", label: "Problems", tip: "When Perry can't work until you act: an engine signed out or out of plan, a connector to sign in again, your computer offline for long." },
  { kind: "recap", label: "Weekly recap", tip: "A look back at last week, on Monday at your brief time or when Perry is next available." },
  { kind: "brief", label: "Daily brief", tip: "What is on today, once a day: meetings, overdue and undated to-dos, what waits on you. Nothing is sent on a day with nothing on." },
  { kind: "headsUp", label: "Heads-ups", tip: "A meeting moved or cancelled, its brief a few minutes before it starts, what to follow up after one, and a to-do from a call that is overdue." },
  { kind: "news", label: "Good news", tip: "A problem fixed, or a long task finished." },
] as const;

/**
 * When Perry's own messages (schedules, watches, the heartbeat) may reach
 * your phone. Due reminders always do, and web chats never buzz anything.
 */
function Manners() {
  const { dashboardKey } = useSession();
  const manners = useQuery(api.dashboard.getManners, { key: dashboardKey });
  const save = useMutation(api.dashboard.setManners);
  const [quiet, setQuietState] = useState({ on: false, start: "22:00", end: "07:00" });
  // The latest hours, kept as they change: a time field can still change as focus leaves it, in the same event as the blur that saves.
  const latest = useRef(quiet);
  const setQuiet = (next: typeof quiet) => { latest.current = next; setQuietState(next); };
  useEffect(() => {
    if (!manners) return;
    latest.current = { on: Boolean(manners.quietHours), start: manners.quietHours?.start ?? "22:00", end: manners.quietHours?.end ?? "07:00" };
    setQuietState(latest.current);
  }, [manners]);
  const store = (next: { setting: "quietHours"; quietHours?: { start: string; end: string } } | { setting: "dailyLimit"; dailyLimit?: number }, success: string) =>
    void save({ key: dashboardKey, ...next }).then(() => toast.success(success), (cause) => toast.error(errorText(cause)));
  // The brief's time, kept as it changes: a time field can still change as focus leaves it, in the same event as the blur that saves.
  const [briefAt, setBriefAt] = useState("08:00");
  const briefLatest = useRef(briefAt);
  useEffect(() => { if (manners) { briefLatest.current = manners.briefAt; setBriefAt(manners.briefAt); } }, [manners?.briefAt]);
  const setNotices = useMutation(api.dashboard.setNotices);
  const notices = (next: { notices?: Partial<Record<NoticeClass, boolean>>; quietImportant?: boolean; briefAt?: string }, success: string) =>
    void setNotices({ key: dashboardKey, ...next }).then(() => toast.success(success), (cause) => toast.error(errorText(cause)));
  const limit = manners?.dailyLimit;
  const hours =(on: boolean, start = latest.current.start, end = latest.current.end) => on ? { quietHours: { start, end } } : {};
  const saveHours = () => { const { on, start, end } = latest.current; if (on) store({ setting: "quietHours", ...hours(true, start, end) }, `Quiet from ${start} to ${end}.`); };
  return (
    <Section title="Messages from Perry" tip="Schedules, watches and check-ins. What quiet hours or the daily limit hold back arrives together later. Due reminders always arrive.">
      <SettingRows>
        <SettingRow label="Quiet hours" htmlFor="quiet-hours"
          control={<Switch id="quiet-hours" checked={quiet.on} disabled={!manners} aria-label="Quiet hours"
            onCheckedChange={(on) => { setQuiet({ ...latest.current, on }); store({ setting: "quietHours", ...hours(on) }, on ? `Quiet from ${latest.current.start} to ${latest.current.end}.` : "Quiet hours off."); }} />}>
          {quiet.on && <div className="mt-3 flex flex-wrap items-center gap-3">
            <span className="text-sm text-muted-foreground">From</span>
            <TimePicker aria-label="Quiet from" value={quiet.start}
              onValueChange={(start) => setQuiet({ ...latest.current, start })} onBlur={saveHours} />
            <span className="text-sm text-muted-foreground">to</span>
            <TimePicker aria-label="Quiet until" value={quiet.end}
              onValueChange={(end) => setQuiet({ ...latest.current, end })} onBlur={saveHours} />
          </div>}
        </SettingRow>
        <SettingRow label="Daily limit"
          control={<>
            {manners && manners.waiting > 0 && <StatusBadge tone="info">{manners.waiting} waiting</StatusBadge>}
            <Select modal={false} items={LIMITS} value={limit ? String(limit) : "none"} disabled={!manners}
              onValueChange={(value) => { if (!value) return; const n = value === "none" ? undefined : Number(value); store({ setting: "dailyLimit", dailyLimit: n }, n ? `At most ${n} a day.` : "No daily limit."); }}>
              <SelectTrigger aria-label="Daily limit" className="min-h-11 w-40 sm:min-h-9"><SelectValue /></SelectTrigger>
              <SelectContent>{LIMITS.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
            </Select>
          </>} />
        <SettingRow label="Quiet hours: problems still come through" htmlFor="quiet-important"
          tip="With this on, quiet hours hold everything except what Perry can't carry on without: an engine signed out, a computer offline, an approval or a question."
          control={<Switch id="quiet-important" checked={manners?.quietImportant === true} disabled={!manners || !quiet.on} aria-label="Quiet hours: problems still come through"
            onCheckedChange={(on) => notices({ quietImportant: on }, on ? "Problems come through quiet hours." : "Quiet hours hold everything.")} />} />
        {NOTICE_SWITCHES.map((item) => (
          <SettingRow key={item.kind} label={item.label} tip={item.tip} htmlFor={`notice-${item.kind}`}
            control={<Switch id={`notice-${item.kind}`} checked={manners?.notices[item.kind] !== false} disabled={!manners} aria-label={item.label}
              onCheckedChange={(on) => notices({ notices: { [item.kind]: on } }, `${item.label} ${on ? "on" : "off"}.`)} />}>
            {manners && (item.kind === "brief" ? manners.notices.brief : item.kind === "recap" && !manners.notices.brief && manners.notices.recap) && <div className="mt-3 flex flex-wrap items-center gap-3">
              <span className="text-sm text-muted-foreground">{manners.rhythm?.enabled && !manners.rhythm.fixedBrief ? "Automatic" : "Brief and recap time"}</span>
              <TimePicker aria-label="Brief and recap time" value={briefAt} onValueChange={(next) => { briefLatest.current = next; setBriefAt(next); }}
                onBlur={() => { if (briefLatest.current !== manners?.briefAt) notices({ briefAt: briefLatest.current }, `Brief and recap time set to ${briefLatest.current}.`); }} />
              <Link href="/settings/rhythm" className="text-xs text-muted-foreground underline underline-offset-4">Your rhythm</Link>
            </div>}
          </SettingRow>
        ))}
        <AwayChannel />
      </SettingRows>
    </Section>
  );
}

const MOUSE_SPEEDS = [
  { value: "slow", label: "Slow" },
  { value: "normal", label: "Normal" },
  { value: "instant", label: "Instant" },
] as const;

const CORNERS = [
  { value: "top-left", label: "Top left" }, { value: "top-right", label: "Top right" },
  { value: "bottom-left", label: "Bottom left" }, { value: "bottom-right", label: "Bottom right" },
] as const;

function CharacterChoice({ setting, label, description }: {
  setting: "outfits" | "reactions" | "sounds" | "sendsAtOnce"; label: string; description?: string;
}) {
  const { dashboardKey: key } = useSession();
  const character = useQuery(api.pet.character, { key });
  const save = useMutation(api.pet.setCharacter);
  const id = `pet-${setting}`;
  return <SettingRow label={label} htmlFor={id} description={description}
    control={<Switch id={id} checked={character?.[setting] ?? true} disabled={!character}
      aria-describedby={description ? `${id}-description` : undefined}
      onCheckedChange={(enabled) => void save({ key, setting, enabled }).catch((cause) => toast.error(errorText(cause)))} />} />;
}

function PetVoice() {
  return (
    <Section title="Voice" description="On Perry’s computer. Choose a microphone from the menu under his name.">
      <SettingRows>
        <CharacterChoice setting="sounds" label="Sounds when listening" />
        <CharacterChoice setting="sendsAtOnce" label="Send what I say right away" description="Turn off to review dictation before sending." />
      </SettingRows>
    </Section>
  );
}

/** The desktop pet on Perry's own computer. */
function DesktopPet() {
  const { dashboardKey } = useSession();
  const pet = useQuery(api.pet.status, { key: dashboardKey });
  const setTheme = useAction(api.pet.setTheme);
  const setPower = useAction(api.pet.setPower);
  const setCorner = useAction(api.pet.setCorner);
  const [pickedCorner, setPickedCorner] = useState<{ from: PetCorner | "custom"; to: PetCorner } | null>(null);
  // A subsequent drag or a change from another dashboard supersedes the local choice.
  if (pickedCorner && pet?.corner !== pickedCorner.from) setPickedCorner(null);
  const corner = pickedCorner?.to ?? pet?.corner;
  const [pickedPower, setPickedPower] = useState<PetPower | null>(null);
  const power = pickedPower ?? pet?.power;
  const screenLook = useQuery(api.screen.getSetting, { key: dashboardKey });
  const speed = useQuery(api.screen.getMouseSpeed, { key: dashboardKey });
  const changeSpeed = useMutation(api.screen.setMouseSpeed);
  const guide = useQuery(api.screen.getPointStyle, { key: dashboardKey });
  const setGuide = useMutation(api.screen.setPointStyle);
  const changeGuide = (values: { color?: string; size?: number }, picker?: HTMLInputElement) =>
    void setGuide({ key: dashboardKey, ...values }).catch(cause => {
      if (picker?.isConnected && picker.value === values.color) picker.value = picker.defaultValue;
      toast.error(errorText(cause));
    });
  const setScreenLook = useMutation(api.screen.setSetting);
  // Shown as picked at once; the file is read back when the pet next checks in.
  const [picked, setPicked] = useState<PetTheme | null>(null);
  const theme = picked ?? pet?.theme;
  return (
    <Section title="Desktop pet">
      <SettingRows>
        <PetControl />
        <SettingRow label="Screen position" description="Choose a corner on the main screen or drag Perry anywhere."
          control={<Select modal={false} items={CORNERS} value={corner === "custom" ? null : corner ?? null} disabled={!pet}
            onValueChange={(value) => {
              if (!value || !pet) return;
              setPickedCorner({ from: pet.corner, to: value });
              void setCorner({ key: dashboardKey, corner: value }).catch((cause) => { setPickedCorner(null); toast.error(errorText(cause)); });
            }}>
            <SelectTrigger aria-label="Screen position" className="min-h-11 w-40 sm:min-h-9"><SelectValue placeholder={corner === "custom" ? "Custom" : "Loading…"} /></SelectTrigger>
            <SelectContent>{CORNERS.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
          </Select>} />
        <CharacterChoice setting="outfits" label="Seasonal outfits" description="A December scarf and a gold star on December 31 and January 1." />
        <CharacterChoice setting="reactions" label="Reactions" description="Perry cheers when you clear your list, tips his hat after meetings with no open promises and naps during quiet hours." />
        <SettingRow label="Pet theme" tip="This computer only. Others follow their system theme."
          control={<ThemeChoice<PetTheme> label="Pet theme" value={theme} onChange={(value) => {
            setPicked(value);
            void setTheme({ key: dashboardKey, theme: value }).catch((cause) => { setPicked(null); toast.error(errorText(cause)); });
          }} />} />
        <SettingRow label="Power" tip="This computer only. How soon the pet stands still when nothing happens: 60 s performance (30 s on battery), 30 s balanced (10 s on battery), 10 s battery saver. He always stands still while the screen is locked, the computer sleeps or it runs hot."
          control={<ToggleGroup aria-label="Pet power" value={power ? [power] : []} onValueChange={(next) => {
            const value = next[0] as PetPower | undefined;
            if (!value) return;
            setPickedPower(value);
            void setPower({ key: dashboardKey, power: value }).catch((cause) => { setPickedPower(null); toast.error(errorText(cause)); });
          }} spacing={0.5} className="w-fit max-w-full rounded-lg border bg-muted/50 p-0.5">
            {([["performance", "Performance"], ["balanced", "Balanced"], ["battery-saver", "Battery saver"]] as const).map(([value, name]) => (
              <ToggleGroupItem key={value} value={value} className="min-h-11 rounded-md px-2.5 text-sm text-muted-foreground hover:bg-transparent aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm sm:min-h-8">{name}</ToggleGroupItem>
            ))}
          </ToggleGroup>} />
        <SettingRow label="Mouse speed" description="Slow down Perry’s pointer to follow along, or jump straight to each target."
          control={<Select modal={false} items={MOUSE_SPEEDS} value={speed ?? null} disabled={!speed}
            onValueChange={value => {
              if (value) void changeSpeed({ key: dashboardKey, speed: value }).catch(cause => toast.error(errorText(cause)));
            }}>
            <SelectTrigger aria-label="Mouse speed" className="w-40"><SelectValue placeholder="Loading…" /></SelectTrigger>
            <SelectContent>{MOUSE_SPEEDS.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
          </Select>} />
        <SettingRow label="On-screen hints" description="Choose the colour and text size Perry uses when you ask him to show you how."
          control={<div className="flex items-center gap-3">
            <input type="color" aria-label="Hint colour" className="size-9 cursor-pointer" disabled={!guide}
              key={guide?.color} defaultValue={guide?.color ?? "#00786f"}
              ref={node => {
                if (!node) return;
                // The native change event commits a choice once the picker closes.
                const save = () => changeGuide({ color: node.value }, node);
                node.addEventListener("change", save);
                return () => node.removeEventListener("change", save);
              }} />
            <ToggleGroup aria-label="Hint text size" value={guide ? [String(guide.size)] : []} disabled={!guide}
              onValueChange={next => { if (next[0]) changeGuide({ size: Number(next[0]) }); }}>
              {[14, 18, 24, 32].map(size => <ToggleGroupItem key={size} value={String(size)} aria-label={size + " pixels"}>{size}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>} />
        <SettingRow label="Screen access in chats" htmlFor="screen-look" tip="Perry can see your screen and use apps. Ask and Auto request approval for each step. Full skips approval. Sensitive actions can still show a countdown. Stop ends control. Screenshots appear in chat."
          control={<Switch id="screen-look" checked={screenLook ?? true} disabled={screenLook === undefined}
            onCheckedChange={(enabled) => void setScreenLook({ key: dashboardKey, enabled }).then(
              () => toast.success(enabled ? "Perry can see your screen and use apps in chats." : "Perry sees the screen only when you show him."),
              (cause) => toast.error(errorText(cause)))} />} />
      </SettingRows>
      <PetDevices />
    </Section>
  );
}

const RETENTION = [
  { value: "off", label: "Off" },
  { value: "day", label: "Keep for 24 hours" },
  { value: "keep", label: "Keep" },
];

function Screenshots() {
  const key = useSession().dashboardKey;
  const current = useQuery(api.media.screenshotRetention, { key });
  const save = useMutation(api.media.setScreenshotRetention);
  return <SettingRow label="Keep computer-use screenshots"
    description="Applies to new screenshots. With Off, you have 30 seconds after a task to keep a frame before Perry replaces it with a summary. Pictures you send with Look stay in chat."
    control={<Select modal={false} items={RETENTION} value={current ?? null} disabled={current === undefined}
      onValueChange={retention => {
        if (retention === "off" || retention === "day" || retention === "keep") {
          void save({ key, retention }).catch(cause => toast.error(errorText(cause)));
        }
      }}>
      <SelectTrigger aria-label="Keep computer-use screenshots" className="min-h-11 w-44 sm:min-h-9"><SelectValue placeholder="Loading…" /></SelectTrigger>
      <SelectContent>{RETENTION.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>} />;
}

function Privacy() {
  const [enabled, setEnabled] = useState(false);
  const [reload, setReload] = useState(false);
  const [error, setError] = useState("");
  const locked = process.env.NEXT_PUBLIC_POSTHOG_ENABLED === "false";
  useEffect(() => { setEnabled(dashboardAnalyticsAllowed()); }, []);
  return (
    <SettingRow label="Share usage diagnostics" htmlFor="usage-diagnostics"
      tip="On by default and saved for this browser. Sends page routes, feature use, performance and error types to PostHog. Never messages, files, keys or recordings."
      description={locked ? "Turned off for this installation." : reload ? "Reload to start sharing." : undefined}
      control={<>
        {reload && <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload</Button>}
        <Switch id="usage-diagnostics" aria-describedby={[(locked || reload) && "usage-diagnostics-description", error && "usage-diagnostics-error"].filter(Boolean).join(" ") || undefined} checked={enabled} disabled={locked} onCheckedChange={next => {
          try { setDashboardAnalyticsConsent(next); setEnabled(next); setReload(next); setError(""); }
          catch { setError("This browser couldn't save it. Nothing changed."); }
        }} />
      </>}>
      {error && <FieldError id="usage-diagnostics-error" className="mt-2">{error}</FieldError>}
    </SettingRow>
  );
}

/** Settings → General's plain choices: the theme and the memory archive, a row each. */
function Preferences() {
  return (
    <Section title="Preferences">
      <SettingRows>
        <ThemeRow />
        <BrainArchive />
      </SettingRows>
    </Section>
  );
}

function ThemeRow() {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return <SettingRow label="Theme" control={<ThemeChoice label="Theme" value={mounted ? (theme ?? "system") : undefined} onChange={setTheme} />} />;
}

const THEMES = [
  { value: "system", label: "System", icon: MonitorIcon },
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
] as const;

/** System, Light or Dark; none pressed while the value is not known yet. Pressing the one pressed keeps it. */
function ThemeChoice<Value extends string>({ label, value, onChange }: { label: string; value: string | undefined; onChange: (value: Value) => void }) {
  return (
    <ToggleGroup aria-label={label} value={value ? [value] : []} onValueChange={(next) => { if (next[0]) onChange(next[0] as Value); }}
      spacing={0.5} className="w-fit max-w-full rounded-lg border bg-muted/50 p-0.5">
      {THEMES.map((option) => (
        <ToggleGroupItem key={option.value} value={option.value} className="min-h-11 rounded-md px-2.5 text-sm text-muted-foreground hover:bg-transparent aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm sm:min-h-8">
          <option.icon />{option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}


/**
 * One service key, entered beside what it unlocks: the Telegram bot token in
 * Telegram, the Gemini API key with the engines, the Composio key under
 * Settings › Connected apps. A key entered here is write-only: it is saved on this computer,
 * and nothing reads one back to the page. You see whether it is set, where it
 * came from, and its last four characters. One saved here overrides one in
 * .env.local; clearing it falls back to that one.
 */
export function KeyRow({ name, className }: { name: SecretName; className?: string }) {
  const { dashboardKey } = useSession();
  const entry = useQuery(api.dashboard.getKeys, { key: dashboardKey })?.find((item) => item.name === name);
  const setKey = useMutation(api.dashboard.setKey);
  const clearKey = useMutation(api.dashboard.clearKey);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  if (!entry) return <div className={className}><ListSkeleton rows={1} /></div>;
  const id = `key-${name}`;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const value = draft.trim();
    if (!value || saving) return;
    setSaving(true);
    setError("");
    try {
      await setKey({ key: dashboardKey, name, value });
      setDraft((current) => current.trim() === value ? "" : current);
      toast.success(name.startsWith("TELEGRAM") ? "Saved. Perry listens to this bot within a few seconds." : "Saved. It takes effect on the next message.");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={cn("py-4", className)} data-key={name}>
      <form onSubmit={(event) => void save(event)}>
        <Field data-invalid={Boolean(error) || undefined}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <FieldLabel htmlFor={id}>{entry.label}<InfoTip>{entry.hint}</InfoTip></FieldLabel>
            </div>
            {/* Unset, the field's placeholder says so. */}
            {entry.set && <StatusBadge tone="success"><span translate="no">Set{entry.preview ? ` · ${entry.preview}` : ""}</span></StatusBadge>}
          </div>
          <SecretInput id={id} name={name} value={draft} placeholder={entry.set ? "Paste a new one to replace it" : "Paste the key"}
            invalid={Boolean(error)} describedBy={error ? `${id}-error` : undefined} save={{ busy: saving }}
            onChange={(value) => { setDraft(value); setError(""); }} />
          {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
        </Field>
      </form>
      {entry.source !== "none" && <div className="mt-2 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
        {/* Saved here: the badge says so. From setup: one saved here takes its place. */}
        {entry.source === "environment" && <span>From Perry&apos;s setup</span>}
        {entry.source === "dashboard" && (
          <ActionButton variant="link" size="xs" className="h-auto px-0 text-xs text-destructive" action={() => clearKey({ key: dashboardKey, name })} success={`${entry.label} cleared.`}
            confirm={{ title: `Clear the ${entry.label}?`, body: "Perry falls back to the key from his setup if there is one. Otherwise anything that needs this key stops working.", label: "Clear" }}>
            Clear
          </ActionButton>
        )}
      </div>}
    </div>
  );
}

/**
 * Settings → Dashboard key: a new key, and signing this browser out. The key
 * itself is never shown here: this page doesn't hold it (server/session.ts).
 */
function Security() {
  const { lock, device } = useSession();
  const rotate = async () => {
    const response = await fetch("/api/session/rotate", { method: "POST", cache: "no-store" });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: unknown } | null;
      throw new Error(typeof body?.error === "string" ? body.error : `Perry's server answered ${response.status}.`);
    }
  };
  // A paired phone or desktop app never rotates the owner's key, nor signs in with it (E70, E78).
  if (device) {
    return (
      <Section title="Dashboard key">
        <p className="text-sm text-pretty text-muted-foreground" data-device-refused>
          {DEVICE_REFUSAL} This {device.kind === "desktop" ? "computer" : "phone"} has a key of its own. To sign it out, unpair it in the app.
        </p>
      </Section>
    );
  }
  return (
    <Section title="Dashboard key">
      <SettingRows>
        <SettingRow label="Rotate key" description="Signs out every other browser."
          tip="Paired phones, desktop apps, connected computers and pets have keys of their own and keep working. The Perry app here picks up the new key by itself."
          control={(
            <ActionButton variant="outline" action={rotate} success="New dashboard key saved. Other browsers are signed out." error="Couldn't rotate the dashboard key"
              confirm={{ title: "Rotate the dashboard key?", body: "Every other browser signed in to Perry is signed out. To sign one in again, choose Open in browser from the Perry app's menu. Paired phones and desktop apps stay signed in.", label: "Rotate key" }}>
              <RefreshCwIcon />Rotate key
            </ActionButton>
          )} />
        <SettingRow label="This browser" tip="To sign in again, choose Open in browser from the Perry app's menu."
          control={<Button variant="outline" onClick={lock}><LockIcon />Sign out</Button>} />
      </SettingRows>
    </Section>
  );
}

const NO_LOGIN = { label: "", url: "", username: "", value: "" };

/**
 * The owner's logins and secrets, for Perry to sign in to websites with
 * computer use. Sent in a chat, one lands here and leaves the chat. Like the
 * keys above, a password goes in and is never shown again: changing one means
 * saving it again under the same name and username.
 */
function Logins() {
  const { dashboardKey } = useSession();
  const logins = useQuery(api.dashboard.getVault, { key: dashboardKey });
  const saveLogin = useMutation(api.dashboard.saveToVault);
  const removeLogin = useMutation(api.dashboard.removeFromVault);
  const now = useNow();
  const [draft, setDraft] = useState(NO_LOGIN);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const edit = (field: keyof typeof NO_LOGIN, value: string) => { setDraft((current) => ({ ...current, [field]: value })); setError(""); };
  const ready = Boolean(draft.label.trim() && draft.value.trim());
  // The same name and username is a login already saved, which this replaces.
  const replacing = logins?.some((login) => login.label === draft.label.trim() && (login.username ?? "") === draft.username.trim());
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.label.trim() || !draft.value.trim() || saving) return;
    setSaving(true);
    try {
      await saveLogin({ key: dashboardKey, label: draft.label, url: draft.url || undefined, username: draft.username || undefined, value: draft.value });
      setDraft((current) => current === draft ? NO_LOGIN : current);
      toast.success(`${draft.label.trim()} added. Perry can sign in with it from the next message.`);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section title="Saved logins" tip="Perry signs in to websites with these. A password sent in a chat moves here. Passwords are never shown again.">
      {logins === undefined ? <ListSkeleton /> : logins.length === 0 ? <EmptyState title="No logins saved" /> : (
        <List label="Logins & secrets">
          {logins.map((login) => (
            <li key={login.id} className="flex items-start justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{login.label}</p>
                {(login.username || login.url) && <p className="truncate text-sm text-muted-foreground">{[login.username, login.url].filter(Boolean).join(" · ")}</p>}
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  {login.by === "assistant" ? "From a chat" : "Added"} {ago(login.updatedAt, now)}
                  {login.lastUsedAt ? ` · used ${ago(login.lastUsedAt, now)}` : " · not used yet"}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button variant="ghost" size="sm" onClick={() => { setDraft({ label: login.label, url: login.url ?? "", username: login.username ?? "", value: "" }); setError(""); document.getElementById("login-value")?.focus(); }}>
                  Change
                </Button>
                <ActionButton variant="ghost" size="sm" className="text-destructive" action={() => removeLogin({ key: dashboardKey, id: login.id })} success={`${login.label} deleted.`}
                  confirm={{ title: `Delete the ${login.label} login?`, body: "Perry can no longer sign in with it. This cannot be undone.", label: "Delete" }}>
                  Delete
                </ActionButton>
              </div>
            </li>
          ))}
        </List>
      )}
      <form onSubmit={(event) => void save(event)} className="mt-6" aria-label="Add a login">
        <h3 className="mb-3 text-sm font-medium">Add a login</h3>
        <Field data-invalid={Boolean(error) || undefined}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-2">
              <FieldLabel htmlFor="login-label">Name</FieldLabel>
              <Input id="login-label" value={draft.label} placeholder="Netflix" autoComplete="off" onChange={(event) => edit("label", event.target.value)} />
            </div>
            <div className="grid gap-2">
              <FieldLabel htmlFor="login-url">Site</FieldLabel>
              <Input id="login-url" value={draft.url} placeholder="https://www.netflix.com/login" autoComplete="off" spellCheck={false} onChange={(event) => edit("url", event.target.value)} />
            </div>
            <div className="grid gap-2">
              <FieldLabel htmlFor="login-username">Username or email</FieldLabel>
              <Input id="login-username" value={draft.username} autoComplete="off" spellCheck={false} onChange={(event) => edit("username", event.target.value)} />
            </div>
            <div className="grid gap-2">
              <FieldLabel htmlFor="login-value">Password or secret</FieldLabel>
              <SecretInput id="login-value" name="login-value" value={draft.value} placeholder="Never shown again" invalid={Boolean(error)} describedBy={error ? "login-error" : undefined}
                onChange={(value) => edit("value", value)} />
            </div>
          </div>
          {error && <FieldError id="login-error">{error}</FieldError>}
        </Field>
        <div className="mt-3 flex min-h-7 flex-wrap items-center gap-2">
          <span className="flex-1" />
          {(ready || saving) && <Button type="submit" variant="outline" size="sm" disabled={saving} aria-busy={saving || undefined}>{saving && <Spinner />}{replacing ? "Replace login" : "Add login"}</Button>}
        </div>
      </form>
    </Section>
  );
}

const countdown = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** Telegram: the bot token, then pairing. Perry answers nobody there until someone claims it with a code. */
function Telegram() {
  const { dashboardKey } = useSession();
  const status = useQuery(api.dashboard.getStatus, { key: dashboardKey });
  const startPairing = useMutation(api.dashboard.startPairing);
  const unclaim = useMutation(api.dashboard.unclaim);
  const checkBot = useAction(api.dashboard.checkBot);
  const now = useNow(1000);
  const [bot, setBot] = useState<{ ok: boolean; text: string } | null>(null);

  if (!status) return <ListSkeleton rows={2} />;
  const remaining = status.pairingExpiresAt !== undefined ? status.pairingExpiresAt - now : undefined;
  const live = Boolean(status.pairingCode) && (remaining === undefined || remaining > 0);

  const botSection = (
    <Section title="Bot" description={status.telegramConfigured ? undefined : "Create one with @BotFather, then paste its token."}
      tip="Perry asks Telegram for new messages, so nothing here is open to the internet.">
      <KeyRow name="TELEGRAM_BOT_TOKEN" className="pt-0" />
      {status.telegramConfigured && (
        <div className="flex flex-wrap items-center gap-3">
          <ActionButton variant="outline" size="sm" action={async () => {
            const result = await checkBot({ key: dashboardKey });
            setBot(result.ok ? { ok: true, text: `Listening as @${result.bot}.` } : { ok: false, text: `The bot isn't working: ${result.error}` });
          }}>Check the bot</ActionButton>
          {bot && <p role="status" className={cn("text-sm", bot.ok ? "text-success" : "text-destructive")}>{bot.text}</p>}
        </div>
      )}
    </Section>
  );
  const pairingSection = status.telegramPaired ? (
    <Section title="Pairing" actions={<StatusBadge tone="success">Paired</StatusBadge>}>
      <SettingRow label={`Working for ${status.ownerName ?? "you"}`} description="Messages from anyone else are ignored." className="py-0"
        control={(
          <ActionButton variant="outline" action={() => unclaim({ key: dashboardKey })} success="Unpaired. Generate a code to pair again."
            confirm={{ title: "Unpair Perry?", body: `Perry stops answering ${status.ownerName ?? "you"} on Telegram until someone pairs it again with a new code.`, label: "Unpair" }}>
            Unpair
          </ActionButton>
        )} />
    </Section>
  ) : (
    <Section title="Pairing" description="Send the code to your bot. Whoever sends it first owns this Perry." actions={<StatusBadge tone="warning">Not paired</StatusBadge>}>
      {live ? (
        <div className="flex flex-wrap items-center gap-3">
          <CodeDisplay label={`Pairing code ${status.pairingCode!.split("").join(" ")}`}>{status.pairingCode!}</CodeDisplay>
          {remaining !== undefined && <span className="nums text-sm text-muted-foreground">Expires in {countdown(remaining)}</span>}
        </div>
      ) : status.pairingCode ? <p className="text-sm text-muted-foreground">That code expired.</p> : null}
      <ActionButton className={live || status.pairingCode ? "mt-4" : undefined} variant={live ? "outline" : "default"} action={() => startPairing({ key: dashboardKey })} success={live ? "New code ready. The old one no longer works." : undefined}>
        <RefreshCwIcon />{live ? "New code" : "Generate code"}
      </ActionButton>
    </Section>
  );
  // Until there is a bot, its token comes first.
  // Keyed, so saving the token moves the Bot section rather than remounting its field.
  return status.telegramConfigured
    ? <><Fragment key="pairing">{pairingSection}</Fragment><Fragment key="bot">{botSection}</Fragment></>
    : <><Fragment key="bot">{botSection}</Fragment><Fragment key="pairing">{pairingSection}</Fragment></>;
}

const WHATSAPP_MODES: Array<{ value: "separate" | "self"; title: string; body: string; icon: ReactNode; warning?: boolean }> = [
  { value: "separate", title: "A separate number", body: "A spare SIM. A ban only takes that number.", icon: <SmartphoneIcon /> },
  { value: "self", title: "My own number", body: "Talk in “Message yourself”. A ban takes your WhatsApp.", icon: <UserIcon />, warning: true },
];

/**
 * WhatsApp, as a linked device (server/whatsapp.ts): choose a number, link it
 * by QR or a code typed on the phone, and for a separate number, claim it
 * from your own WhatsApp with the pairing code.
 */
function WhatsApp() {
  const { dashboardKey } = useSession();
  const state = useQuery(api.whatsapp.status, { key: dashboardKey });
  const startLinking = useMutation(api.whatsapp.startLinking);
  const unlink = useMutation(api.whatsapp.unlink);
  const newCode = useMutation(api.whatsapp.newPairingCode);
  /** Picked here, else the way it was linked before, else a separate number. */
  const [picked, setMode] = useState<"separate" | "self" | null>(null);
  const now = useNow(1000);
  const [byCode, setByCode] = useState(false);
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");

  if (!state) return <ListSkeleton rows={2} />;
  const mode = picked ?? state.mode ?? "separate";
  // Before anything is linked, a dropped connection is still linking: the QR or code comes back on its own.
  const linking = state.wanted && (["starting", "qr", "code"].includes(state.status) || (state.status === "disconnected" && !state.number));
  const linked = state.wanted && !linking && (state.status === "connected" || state.status === "disconnected");
  const refreshed = state.updatedAt ? `Updated ${ago(state.updatedAt, now)}` : null;
  const link = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    try {
      await startLinking({ key: dashboardKey, mode, ...(byCode ? { phone } : {}) });
    } catch (cause) {
      setError(errorText(cause));
    }
  };
  const phoneOf = state.mode === "self" ? "your" : "Perry's";

  return (
    <>
      <Alert variant="quiet" className="mb-6">
        <ShieldAlertIcon />
        <AlertTitle>WhatsApp may ban the number</AlertTitle>
        <AlertDescription>Perry links like WhatsApp Web, which WhatsApp doesn&apos;t allow.</AlertDescription>
      </Alert>

      {!state.wanted && (
        <form onSubmit={(event) => void link(event)} className="space-y-4">
          {state.status === "expired" && <Alert variant="quiet"><AlertTitle>The code ran out</AlertTitle><AlertDescription>Get a new code when your phone is ready.</AlertDescription></Alert>}
          {state.status === "logged-out" && <Alert variant="destructive"><AlertTitle>Unlinked</AlertTitle><AlertDescription>{state.error ?? "WhatsApp was unlinked on the phone."} Link it again below.</AlertDescription></Alert>}
          <ChoiceCards label="Which number Perry uses" value={mode} options={WHATSAPP_MODES} onChange={setMode} />
          <div>
            <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={byCode} onCheckedChange={setByCode} />
              Link with a code instead of a QR
            </label>
            {byCode && (
              <Field className="mt-3 max-w-xs" data-invalid={Boolean(error) || undefined}>
                <FieldLabel htmlFor="whatsapp-phone">{mode === "self" ? "Your" : "Perry's"} phone number</FieldLabel>
                <Input id="whatsapp-phone" inputMode="tel" autoComplete="tel" placeholder="+91 98765 43210" value={phone} onChange={(event) => setPhone(event.target.value)} />
              </Field>
            )}
            {error && <FieldError className="mt-2">{error}</FieldError>}
          </div>
          <Button type="submit">{state.status === "expired" ? "Get a new code" : "Link WhatsApp"}</Button>
        </form>
      )}

      {linking && (
        <div>
          <div className="flex items-baseline gap-2"><h2 className="font-semibold">Link {state.mode === "self" ? "your WhatsApp" : "Perry's number"}</h2><StatusBadge tone="info">Waiting for the phone</StatusBadge></div>
          {state.status === "qr" && state.qr && (
            <div className="mt-4 flex flex-wrap items-start gap-6">
              {/* eslint-disable-next-line @next/next/no-img-element -- a QR made on this computer */}
              <img src={state.qr} alt="WhatsApp link QR code" width={220} height={220} className="rounded-lg bg-white p-2" />
              <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
                <li>On {phoneOf} phone, open WhatsApp.</li>
                <li>Settings › Linked devices › Link a device.</li>
                <li>Scan this code.</li>
              </ol>
              {refreshed && <p className="basis-full text-xs text-muted-foreground" role="status">{refreshed}</p>}
            </div>
          )}
          {state.status === "code" && state.code && (
            <div className="mt-4 space-y-3">
              <CodeDisplay>{state.code}</CodeDisplay>
              <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
                <li>On {phoneOf} phone: WhatsApp › Settings › Linked devices › Link a device.</li>
                <li>Tap &ldquo;Link with phone number instead&rdquo;, then type this code.</li>
              </ol>
              {refreshed && <p className="text-xs text-muted-foreground" role="status">{refreshed}</p>}
            </div>
          )}
          {state.status === "starting" && <Waiting>Starting WhatsApp…</Waiting>}
          {state.error && <p className="mt-3 text-sm text-destructive">{state.error}</p>}
          <ActionButton className="mt-4" variant="outline" action={() => unlink({ key: dashboardKey })}>Cancel</ActionButton>
        </div>
      )}

      {linked && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-start gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-2">
                <h2 className="font-semibold">{state.mode === "self" ? "Your WhatsApp" : "Perry's number"}{state.number ? ` · ${state.number}` : ""}</h2>
                {state.status === "connected"
                  ? <StatusBadge tone={state.paired ? "success" : "warning"}>{state.paired ? "Linked" : "Linked, waiting for you"}</StatusBadge>
                  : <StatusBadge tone="warning">Reconnecting</StatusBadge>}
              </div>
              <p className="mt-1 text-sm text-pretty text-muted-foreground">
                {state.mode === "self"
                  ? "Talk to Perry in your “Message yourself” chat. Its replies there start with \u{1F916}."
                  : state.paired ? "Message this number from your WhatsApp. Others get no answer." : "Claim it from your own WhatsApp with the code below."}
              </p>
              {state.status === "disconnected" && state.error && <p className="mt-1 text-sm text-muted-foreground">{state.error}</p>}
            </div>
            <ActionButton variant="outline" action={() => unlink({ key: dashboardKey })} success="Unlinked."
              confirm={{ title: "Unlink WhatsApp?", body: "Perry logs out of WhatsApp and stops answering there. You can link it again any time.", label: "Unlink" }}>
              Unlink
            </ActionButton>
          </div>
          {state.mode === "separate" && !state.paired && (
            <div>
              <h3 className="font-medium">Send this from your own WhatsApp to {state.number ?? "Perry's number"}</h3>
              {state.pairingCode ? (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <CodeDisplay>{state.pairingCode}</CodeDisplay>
                </div>
              ) : <p className="mt-2 text-sm text-muted-foreground">That code expired.</p>}
              <ActionButton className="mt-3" variant="outline" size="sm" action={() => newCode({ key: dashboardKey })}><RefreshCwIcon />New code</ActionButton>
            </div>
          )}
        </div>
      )}

    </>
  );
}

/**
 * Where Perry's own messages go when you're away: one app, chosen here once
 * both Telegram and WhatsApp are paired. Replies always go where you wrote.
 */
function AwayChannel() {
  const { dashboardKey } = useSession();
  const state = useQuery(api.whatsapp.status, { key: dashboardKey });
  const setHome = useMutation(api.whatsapp.setHomeChannel);
  const both = state?.paired && state.telegramPaired;
  const choices = [{ value: "telegram", label: "Telegram" }, { value: "whatsapp", label: "WhatsApp" }];
  return (
    <SettingRow label="Deliver to" tip="Replies always go where you wrote. Perry's own messages go here."
      description={!state || both ? undefined : (
        <>
          {state.paired || state.telegramPaired ? `${state.paired ? "WhatsApp" : "Telegram"}. Connect both to choose: ` : "Connect "}
          <Link href="/settings/telegram" className="link">Telegram</Link>{" or "}<Link href="/settings/whatsapp" className="link">WhatsApp</Link>.
        </>
      )}
      control={!state ? <Skeleton className="h-9 w-40" /> : both ? (
        <Select modal={false} items={choices} value={state.homeChannel ?? null}
          onValueChange={(channel) => { if (channel !== "telegram" && channel !== "whatsapp") return; void setHome({ key: dashboardKey, channel }).then(() => toast.success(`Perry will reach you on ${channel === "telegram" ? "Telegram" : "WhatsApp"}.`), (cause) => toast.error(errorText(cause))); }}>
          <SelectTrigger aria-label="Where Perry reaches you" className="min-h-11 w-40 sm:min-h-9"><SelectValue /></SelectTrigger>
          <SelectContent>{choices.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
      ) : undefined} />
  );
}
