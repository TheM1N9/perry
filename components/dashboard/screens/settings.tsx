"use client";

import { useTheme } from "next-themes";
import { ChevronRightIcon, ExternalLinkIcon, LockIcon, MonitorIcon, MoonIcon, RefreshCwIcon, ShieldAlertIcon, ShieldCheckIcon, SmartphoneIcon, SunIcon, UserIcon } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { useAction, useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { noteHref } from "@/convex/lib/notes";
import type { Id } from "@/convex/_generated/dataModel";
import type { EngineUpdating, EngineView } from "@/convex/engines";
import { ACCESS_HINTS, ACCESS_LABELS, ACCESSES, type Access } from "@/convex/lib/commands";
import { ENGINE_LABELS, SIGN_IN_LABELS, type EngineKind, type EngineUpdate, type LoginInteraction } from "@/convex/lib/engines";
import type { PetTheme } from "@/convex/pet";
import type { SecretName } from "@/convex/secrets";
import type { SettingsSection } from "@/lib/settings";
import { ago, errorText, useNow } from "@/lib/format";
import { DEVICE_REFUSAL, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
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
import { PerryShare, PlanUsage, planState, RefreshPlans, usePlans } from "./usage";
import { WARN_PERCENT } from "@/convex/lib/usage";
import type { EngineOverview } from "@/convex/usage";
import { ProviderIcon } from "../provider-icon";
import { SaveStatus, useAutosave } from "../autosave";
import { EngineChoice, useEngineChoices } from "../default-engine";
import { dashboardAnalyticsAllowed, setDashboardAnalyticsConsent } from "@/lib/analytics";
import { ActionButton, CodeDisplay, CommandLine, EmptyState, InfoTip, List, ListSkeleton, SecretInput, Section, SettingRow, SettingRows, StatusBadge, type Tone } from "../common";
import { Internet } from "./internet";
import { ChatRetention } from "../chat-retention";

/**
 * What each section of Settings holds (lib/settings.ts names them and puts
 * them in groups). Each key sits beside what it unlocks; the Composio key is
 * with the connectors, in Apps & skills.
 */
const SECTIONS: Record<SettingsSection, () => ReactNode> = {
  general: () => <><YourAssistant /><Preferences /><Updates /></>,
  engines: () => <EnginesSection />,
  devices: () => <DevicesSection />,
  access: () => <><NewChatAccess /><ApprovalRules /><RecentRequests /></>,
  chats: () => <ChatRetention />,
  notifications: () => <Manners />,
  telegram: () => <Telegram />,
  whatsapp: () => <WhatsApp />,
  "desktop-pet": () => <><DesktopPet /><Shortcuts /><MeetingSettings groqKey={<KeyRow name="GROQ_API_KEY" className="mt-3 border-t" />} /></>,
  people: () => <People />,
  activity: () => <Activity />,
  internet: () => <Internet />,
  logins: () => <Logins />,
  security: () => <Security />,
};

/** One section of Settings, inside the page and its nav (settings-shell.tsx). */
export function SettingsSectionScreen({ section }: { section: SettingsSection }) {
  const Content = SECTIONS[section];
  return <Content />;
}

/**
 * Settings → Engines: the default, each engine with its plan, and Perry's share. Shown once all of it is in (the
 * client keeps each answer, so the parts read it at once): each part arriving on its own would push the next down.
 */
function EnginesSection() {
  const { dashboardKey } = useSession();
  const computers = useQuery(api.engines.list, { key: dashboardKey });
  const current = useQuery(api.dashboard.getDefaultEngine, { key: dashboardKey });
  const { value: plans, unavailable } = usePlans();
  if (computers === undefined || current === undefined || (plans === undefined && !unavailable)) {
    // Not a Section: a search jump (?find=Engines) would mark this and lose it when the real one mounts.
    return <div aria-busy data-section-loading><ListSkeleton rows={4} /></div>;
  }
  return <><DefaultEngine /><Engines /><PerryShare /></>;
}

/** Settings → Devices: what is paired, the computers Perry works on, and sync. Shown together, as Engines is, so a jump to Sync lands on it. */
function DevicesSection() {
  const { dashboardKey } = useSession();
  const devices = useQuery(api.devices.list, { key: dashboardKey });
  const compute = useQuery(api.dashboard.getCompute, { key: dashboardKey });
  const sync = useQuery(api.sync.status, { key: dashboardKey });
  if (devices === undefined || compute === undefined || sync === undefined) return <div aria-busy data-section-loading><ListSkeleton rows={4} /></div>;
  return <><Devices /><Computers /><SyncDevices /></>;
}

/**
 * The engine Perry uses unless a chat or job picks another, chosen by the
 * owner and changed here. New web chats start on it; phone, schedule and task
 * chats without one of their own move to it from their next turn; a web chat
 * already started keeps its own. Unset, Perry asks before any turn.
 */
function DefaultEngine() {
  const { dashboardKey } = useSession();
  const current = useQuery(api.dashboard.getDefaultEngine, { key: dashboardKey });
  const reported = useEngineChoices();
  const setDefault = useMutation(api.dashboard.setDefaultEngine).withOptimisticUpdate((store, args) => {
    store.setQuery(api.dashboard.getDefaultEngine, { key: args.key }, args.engine);
  });
  const choose = (engine: EngineKind) => void setDefault({ key: dashboardKey, engine })
    .then(() => toast.success(`Perry now uses ${ENGINE_LABELS[engine]} by default.`), (cause) => toast.error(errorText(cause)));
  // The default stays listed while no connected computer reports it.
  const engines = reported && current && !reported.some((engine) => engine.kind === current)
    ? [...reported, { kind: current, label: ENGINE_LABELS[current], ready: false, detail: "No connected computer has it right now." }]
    : reported;
  return (
    <Section title="Default engine" tip="For new chats, phone messages, schedules and tasks. Chats already started keep theirs.">
      {current === undefined || engines === undefined ? <ListSkeleton rows={1} />
        : engines.length === 0 ? (
          <EmptyState title="No engines yet">In the Perry app’s menu, choose Start Perry, or Restart Perry if it says he’s running.</EmptyState>
        ) : (
          <div className="grid gap-3">
            {current === null && (
              <Alert variant="quiet">
                <AlertTitle>Choose one to start chatting</AlertTitle>
              </Alert>
            )}
            <EngineChoice engines={engines} value={current ?? undefined} current={current ?? undefined} onChange={choose} />
          </div>
        )}
    </Section>
  );
}

/**
 * Perry thinks with a coding agent on a connected computer, signed in with the
 * owner's own subscription: each computer's engines, signing them in and out,
 * and how much of each plan is used (convex/usage.ts). A plan is the account's,
 * not the computer's, so it shows once: of the computers on the account last
 * read, under one online and signed in, or else the first. The Gemini API key, Antigravity's way in, is entered here too.
 */
function Engines() {
  const { dashboardKey } = useSession();
  const computers = useQuery(api.engines.list, { key: dashboardKey });
  const { value: plans, unavailable } = usePlans();
  const now = useNow(30_000);
  // Both at once, so the plans don't push the rows down as they arrive (EnginesSection waits for them already).
  const loading = computers === undefined || (plans === undefined && !unavailable);
  const planOn = new Map<EngineKind, { plan: EngineOverview; computer: Id<"runners"> }>();
  for (const plan of plans?.engines ?? []) {
    const all = (computers ?? []).flatMap((computer) => computer.engines.filter((engine) => engine.kind === plan.kind)
      .map((engine) => ({ id: computer.id, online: computer.online, signedIn: engine.signedIn, account: `${engine.auth.label ?? ""} ${engine.auth.email ?? ""}` })));
    // By account, not by which computer read it last: two on one account take turns, and the plan would move between them.
    const reader = all.find((computer) => computer.id === (plan.from.limits ?? plan.from.unread ?? plan.from.hit)?.id);
    const on = reader ? all.filter((computer) => computer.account === reader.account) : all;
    const shown = on.find((computer) => computer.online && computer.signedIn) ?? on.find((computer) => computer.signedIn) ?? on[0];
    if (shown) planOn.set(plan.kind, { plan, computer: shown.id });
  }
  const planOf = (runnerId: Id<"runners">, kind: EngineKind) => planOn.get(kind)?.computer === runnerId ? planOn.get(kind)?.plan : undefined;

  return (
    <Section title="Engines" tip={`Coding agents on your computers, signed in with your own subscriptions. Usage counts all your use of a plan; Perry warns from ${WARN_PERCENT}%.`}
      actions={plans && computers?.length ? <RefreshPlans overview={plans} now={now} /> : undefined}>
      {loading && <ListSkeleton rows={2} />}
      {!loading && computers.length === 0 && <EmptyState title="No computer connected">In the Perry app’s menu, choose Start Perry, or Restart Perry if it says he’s running.</EmptyState>}
      {!loading && computers.length > 0 && (
        <div className="space-y-6">
          {computers.map((computer) => (
            <div key={computer.id} aria-label={computer.name} role="group">
              <div className="flex flex-wrap items-baseline gap-2">
                <h3 className="font-medium">{computer.name}</h3>
                <StatusBadge>{computer.online ? "Online" : "Offline"}</StatusBadge>
              </div>
              {!computer.online && <p className="mt-0.5 text-xs text-muted-foreground">Start Perry on it.</p>}
              {computer.online && computer.engines.length === 0 && <Waiting>Checking its engines…</Waiting>}
              <List label={`Engines on ${computer.name}`} className="mt-1">
                {computer.engines.map((engine) => <li key={engine.kind} className="py-4"><EngineRow runnerId={computer.id} computer={computer.name} online={computer.online} engine={engine} usage={planOf(computer.id, engine.kind)} now={now} /></li>)}
              </List>
            </div>
          ))}
        </div>
      )}
      <KeyRow name="GEMINI_API_KEY" className="mt-4 border-t" />
    </Section>
  );
}

/**
 * One engine on one computer, by its logo: whether it is there and signed in, signing it in or out, and in Settings
 * how much of its plan is used. The welcome page shows it too.
 */
export function EngineRow({ runnerId, computer, online, engine, usage, now }: {
  runnerId: Id<"runners">; computer: string; online: boolean; engine: EngineView; usage?: EngineOverview; now?: number;
}) {
  const { dashboardKey } = useSession();
  const requestAuth = useMutation(api.engines.requestAuth);
  const requestUpdate = useMutation(api.engineUpdates.request);
  const requestInstall = useMutation(api.engineUpdates.install);
  const request = engine.request;
  const updating = engine.updating;
  const updatingNow = updating?.status === "queued" || updating?.status === "waiting" || updating?.status === "running";
  const pending = request?.status === "queued" || request?.status === "running";
  // Not on that computer: Perry installs it there himself, into his own folder (runner/versions.ts, installPlan).
  const installable = online && !engine.installed && Boolean(engine.installable);
  const installFailed = installable && updating?.install && updating.status === "error";
  const unavailable = !online ? "This computer is offline." : !engine.installed
    ? installable ? `${engine.label} isn't installed on this computer yet.` : `${engine.label} isn't installed or can't start on this computer.` : null;
  // Too old for Perry: it is updated before it is signed in.
  const outdated = engine.update?.need === "required";
  // A provider account or key is connected. OpenCode's free models answer without one.
  const connected = Boolean(engine.auth.type || engine.auth.label);
  const state: { tone: Tone; label: string } = !online ? { tone: "neutral", label: "Offline" }
    : !engine.installed ? { tone: "danger", label: `${engine.label} unavailable` }
    : engine.signedIn && !connected ? { tone: "success", label: "Ready" }
    : engine.signedIn ? { tone: "success", label: "Signed in" } : { tone: "warning", label: "Signed out" };
  const update: { tone: Tone; label: string } | null = online && engine.update
    ? engine.update.need === "required" ? { tone: "danger", label: "Update required" } : { tone: "info", label: "Update available" }
    : null;
  const running = usage && now !== undefined ? planState(usage, now) : null;
  // One pill at most, for what needs you first; everything else is said in words beside it.
  const pill = update?.tone === "danger" ? update : state.tone === "danger" || state.tone === "warning" ? state : running;
  const plan = engine.auth.plan ? ` ${engine.auth.plan[0].toUpperCase()}${engine.auth.plan.slice(1)}` : "";
  const account = engine.signedIn
    ? connected
      ? `${engine.auth.label ?? "Signed in"}${plan}${engine.auth.email ? ` · ${engine.auth.email}` : ""}`
      : "No account needed for its free models."
    : engine.auth.type ? `${engine.label} is using ${engine.auth.label ?? engine.auth.type}` : "Not signed in";
  const interaction = request?.status === "running" ? request.interaction : undefined;
  const ask = (kind: "login" | "logout", method?: string) => requestAuth({ key: dashboardKey, runnerId, engine: engine.kind, kind, ...(method ? { method } : {}) });
  // Antigravity is experimental: a Gemini API key is the way in, and Google's own sign-in comes with Google's warning.
  const experimental = engine.kind === "antigravity";
  return (
    <div aria-label={`${engine.label} on ${computer}`} className="flex gap-3">
      <span className="grid size-8 shrink-0 place-items-center rounded-md border bg-background" aria-hidden>
        <ProviderIcon engine={engine.kind} className="size-[18px]" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-sm font-medium">{engine.label}</span>
              {usage && <InfoTip>{usage.note}</InfoTip>}
              {pill && <StatusBadge tone={pill.tone}>{pill.label}</StatusBadge>}
              <span className="text-xs text-muted-foreground">
                {[experimental && "Experimental", pill !== state && state.label, update && pill !== update && update.label, running && pill !== running && running.label, engine.version].filter(Boolean).join(" · ")}
              </span>
            </div>
            <p className="mt-0.5 text-sm text-muted-foreground">{account}{unavailable && ` · ${unavailable}`}</p>
            {engine.message && !installable && <p className="mt-0.5 text-sm text-pretty text-muted-foreground">{engine.message}</p>}
          </div>
          {engine.signedIn && connected
            ? <ActionButton variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" disabled={Boolean(unavailable) || pending}
                action={() => ask("logout")}
                confirm={{ title: `Sign out of ${engine.label} on ${computer}?`, body: `Perry can't use ${engine.label} on this computer until you sign in again.`, label: "Sign out" }}>Sign out</ActionButton>
            : installable && !updatingNow
              ? <ActionButton size="sm" action={() => requestInstall({ key: dashboardKey, runnerId, engine: engine.kind })}>{installFailed ? "Try again" : `Install ${engine.label}`}</ActionButton>
            // Signing in shows only when it can happen: offline, missing or too old, the line above says why instead.
            : unavailable || pending || outdated ? null
            : experimental
              ? (
                <div className="flex flex-wrap gap-2">
                  <ActionButton size="sm" action={() => ask("login", "gemini-api-key")}>Use Gemini API key</ActionButton>
                  <ActionButton variant="outline" size="sm" action={() => ask("login", "oauth-personal")}
                    confirm={{ title: "Sign in with Google? (Experimental)", body: <GoogleWarning />, label: "Sign in anyway" }}>{SIGN_IN_LABELS[engine.kind]}</ActionButton>
                </div>
              )
            : engine.methods?.length
              ? (
                <div className="flex flex-wrap gap-2">
                  {engine.methods.map((method, index) => (
                    <ActionButton key={method.id} variant={index ? "outline" : "default"} size="sm" action={() => ask("login", method.id)}>{method.label}</ActionButton>
                  ))}
                </div>
              )
              : <ActionButton size="sm" action={() => ask("login")}>{SIGN_IN_LABELS[engine.kind]}</ActionButton>}
        </div>
        {experimental && !engine.signedIn && (
          <p className="mt-2 text-xs text-pretty text-muted-foreground">
            Google may suspend accounts that sign in this way. A Gemini API key is safer. <a className="link" href="https://antigravity.google/docs/faq/" target="_blank" rel="noopener noreferrer">Google&apos;s FAQ</a>
          </p>
        )}
        {updatingNow
          ? <UpdateProgress engine={engine.label} computer={computer} updating={updating} />
          : installFailed
            ? (
              <div className="mt-3 border-l-2 border-destructive pl-3" role="alert" data-engine-update="error">
                <p className="text-sm font-medium text-destructive">{engine.label} didn&apos;t install</p>
                <p className="mt-0.5 text-xs text-pretty text-muted-foreground">Check the computer&apos;s internet, then try again.</p>
                {(updating.error || updating.output) && <Folded label="Technical details"><Printed output={[updating.error, updating.output].filter(Boolean).join("\n\n")} /></Folded>}
              </div>
            )
          : online && engine.update && (
            <UpdateSteps engine={engine.label} computer={computer} update={engine.update} last={updating}
              onUpdate={() => requestUpdate({ key: dashboardKey, runnerId, engine: engine.kind })} />
          )}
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
        {usage && now !== undefined && <PlanUsage engine={usage} runnerId={runnerId} accountPlan={engine.auth.plan} now={now} />}
      </div>
    </div>
  );
}

/**
 * An engine whose CLI should be updated. Too old for Perry, it takes no new
 * replies until it is; otherwise it is only a newer release. Update has that
 * computer's Perry run the command (convex/engineUpdates.ts); the command is
 * folded away beneath it, for the owner who would rather run it there, and
 * Perry notices that by himself too. One that needs admin rights Perry leaves
 * to the owner, with the command in plain sight; one that failed says what it
 * printed.
 */
function UpdateSteps({ engine, computer, update, last, onUpdate }: {
  engine: string; computer: string; update: EngineUpdate; last?: EngineUpdating; onUpdate: () => Promise<unknown>;
}) {
  const required = update.need === "required";
  // How the last try went, while it is still this version to update from.
  const tried = last?.from === update.version ? last : undefined;
  const elevate = tried?.status === "elevate" && tried.command;
  const failed = tried?.status === "error";
  return (
    <div className={cn("mt-3 border-l-2 pl-3", required && "border-destructive")} role={required ? "alert" : "status"} data-engine-update={tried?.status ?? "none"}>
      <p className={cn("text-sm font-medium", required && "text-destructive")}>{required ? `Update ${engine} to keep using it` : `Update available for ${engine}`}</p>
      {!elevate && (
        <ActionButton size="sm" className="mt-2" variant={required ? "default" : "outline"} action={onUpdate}>{failed ? "Try again" : "Update"}</ActionButton>
      )}
      {elevate && <p className="mt-2 text-sm text-pretty text-muted-foreground">Needs administrator rights. Run this in a terminal as administrator:</p>}
      {failed && <p className="mt-2 text-sm text-pretty text-destructive">The update couldn’t be installed. Try again.</p>}
      {failed && (tried?.error || tried?.output) && <Folded label="Technical details"><Printed output={[tried?.error, tried?.output].filter(Boolean).join("\n\n")} /></Folded>}
      {elevate
        ? <div className="mt-3 max-w-md"><CommandLine>{elevate}</CommandLine></div>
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
    <div className="mt-3 border-l-2 border-primary/60 pl-3" role="status" data-engine-update={updating.status}>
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
    <div className="mt-3 border-l-2 border-primary/60 pl-3" role="status">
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
  const limit = manners?.dailyLimit;
  const hours = (on: boolean, start = latest.current.start, end = latest.current.end) => on ? { quietHours: { start, end } } : {};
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
        <AwayChannel />
      </SettingRows>
    </Section>
  );
}

/** Perry on the desktop: the platypus, turned on or off here. */
function DesktopPet() {
  const { dashboardKey } = useSession();
  const pet = useQuery(api.pet.status, { key: dashboardKey });
  const setTheme = useAction(api.pet.setTheme);
  const screenLook = useQuery(api.screen.getSetting, { key: dashboardKey });
  const setScreenLook = useMutation(api.screen.setSetting);
  // Shown as picked at once; the file is read back when the pet next checks in.
  const [picked, setPicked] = useState<PetTheme | null>(null);
  const theme = picked ?? pet?.theme;
  return (
    <Section title="Desktop pet">
      <SettingRows>
        <PetControl />
        <SettingRow label="Pet theme" tip="This computer only. Others follow their system theme."
          control={<ThemeChoice<PetTheme> label="Pet theme" value={theme} onChange={(value) => {
            setPicked(value);
            void setTheme({ key: dashboardKey, theme: value }).catch((cause) => { setPicked(null); toast.error(errorText(cause)); });
          }} />} />
        <SettingRow label="Screen access in chats" htmlFor="screen-look" tip="Perry may look when a question needs it. Captures show in the chat."
          control={<Switch id="screen-look" checked={screenLook ?? true} disabled={screenLook === undefined}
            onCheckedChange={(enabled) => void setScreenLook({ key: dashboardKey, enabled }).then(
              () => toast.success(enabled ? "Perry can look at your screen when a question needs it." : "Perry sees the screen only when you show him."),
              (cause) => toast.error(errorText(cause)))} />} />
      </SettingRows>
      <PetDevices />
    </Section>
  );
}

function Privacy() {
  const [enabled, setEnabled] = useState(false);
  const [reload, setReload] = useState(false);
  const [error, setError] = useState("");
  const locked = process.env.NEXT_PUBLIC_POSTHOG_ENABLED === "false";
  useEffect(() => { setEnabled(dashboardAnalyticsAllowed()); }, []);
  return (
    <SettingRow label="Share usage diagnostics" htmlFor="usage-diagnostics"
      tip="Saved for this browser. Sends page routes, feature use, performance and error types to PostHog. Never messages, files, keys or recordings."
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

/** Settings → General's plain choices: the theme, the memory archive and diagnostics, a row each. */
function Preferences() {
  return (
    <Section title="Preferences">
      <SettingRows>
        <ThemeRow />
        <BrainArchive />
        <Privacy />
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
 * Telegram, the Gemini API key with the engines, the Composio key with the
 * connectors. A key entered here is write-only: it is saved on this computer,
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

/** What Perry remembers about one person: from the owner's chats, and from theirs, each forgettable. */
function Remembered({ items }: { items?: Array<{ id: Id<"memories">; text: string; from: "you" | "them" }> }) {
  const { dashboardKey } = useSession();
  const forget = useMutation(api.dashboard.deleteMemory);
  if (!items?.length) return null;
  return (
    <ul className="mt-2 grid gap-1 border-l pl-3">
      {items.map((item) => (
        <li key={item.id} className="group flex items-start justify-between gap-2 text-sm">
          <p className="min-w-0 text-pretty">
            <span className="text-foreground">{item.text}</span>
            <span className="ml-1.5 text-xs text-muted-foreground">{item.from === "you" ? "from your chats" : "from their chat"}</span>
          </p>
          <ActionButton variant="ghost" size="sm" className="h-6 shrink-0 px-2 text-xs text-muted-foreground opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
            action={() => forget({ key: dashboardKey, id: item.id })} success="Forgotten.">Forget</ActionButton>
        </li>
      ))}
    </ul>
  );
}

const PEOPLE_STATUS = { allowed: { label: "Talks with Perry", tone: "success" }, pending: { label: "Waiting for you", tone: "warning" }, blocked: { label: "Blocked", tone: "neutral" }, known: { label: "Not yet", tone: "neutral" } } as const;

/**
 * Who Perry talks with besides the owner, on WhatsApp and Telegram
 * (convex/contacts.ts): allowed once, by the owner, then both ways. Each chat
 * is sealed off from everything of the owner's; its brief is all Perry knows
 * of the owner there.
 */
function People() {
  const { dashboardKey } = useSession();
  const people = useQuery(api.contacts.listForDashboard, { key: dashboardKey });
  const remembered = useQuery(api.contacts.memoriesForDashboard, { key: dashboardKey });
  const set = useMutation(api.contacts.setForDashboard);
  const now = useNow();
  const [editing, setEditing] = useState<Id<"contacts"> | null>(null);

  return (
    <Section title="Contacts" tip="What Perry learns about someone in your chats stays in yours, and from theirs in theirs. You're asked before Perry first talks with anyone.">
      {people === undefined ? <ListSkeleton /> : people.length === 0 && !remembered?.others.length ? <EmptyState title="Nobody yet" /> : (
        <List label="People">
          {people.map((person) => (
            <li key={person.id} className="py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-medium">{person.name}</p>
                    <StatusBadge tone={PEOPLE_STATUS[person.status].tone}>{PEOPLE_STATUS[person.status].label}</StatusBadge>
                  </div>
                  <p className="truncate text-sm text-muted-foreground">
                    {[person.kind === "group" ? "Group" : person.handle, person.channel === "whatsapp" ? "WhatsApp" : "Telegram"].filter(Boolean).join(" · ")} · {ago(person.updatedAt, now)}
                  </p>
                  {editing !== person.id && (
                    <p className="mt-1 text-sm text-pretty text-muted-foreground">
                      {person.brief ? <>May share: <span className="text-foreground">{person.brief}</span></> : "Shares nothing about you."}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {person.chatId && <Button variant="ghost" size="sm" render={<Link href={`/chat/${person.chatId}`} />}>Open chat</Button>}
                  {remembered?.pages[person.id] && <Button variant="ghost" size="sm" render={<Link href={noteHref(remembered.pages[person.id])} />}>Page</Button>}
                  {editing !== person.id && <Button variant="ghost" size="sm" onClick={() => setEditing(person.id)}>Brief</Button>}
                  {person.status === "blocked"
                    ? <ActionButton variant="ghost" size="sm" action={() => set({ key: dashboardKey, id: person.id, status: "allowed" })} success={`Perry talks with ${person.name} again.`}>Allow</ActionButton>
                    : <ActionButton variant="ghost" size="sm" className="text-destructive" action={() => set({ key: dashboardKey, id: person.id, status: "blocked" })} success={`${person.name} is blocked.`}
                        confirm={{ title: `Block ${person.name}?`, body: "Perry stops answering them and will not write to them. You can allow them again here.", label: "Block" }}>Block</ActionButton>}
                </div>
              </div>
              <Remembered items={remembered?.byContact[person.id]} />
              {editing === person.id && (
                <Brief key={person.id} id={person.id} name={person.name} brief={person.brief ?? ""} onDone={() => setEditing(null)}
                  save={(brief) => set({ key: dashboardKey, id: person.id, brief })} />
              )}
            </li>
          ))}
        </List>
      )}
      {remembered && remembered.others.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-2 text-sm font-medium">Others you&apos;ve told Perry about</h3>
          <List label="Others you've told Perry about">
            {remembered.others.map((person) => (
              <li key={person.pageId ?? person.name} className="py-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">{person.name}</p>
                  {person.pageId && <Button variant="ghost" size="sm" render={<Link href={noteHref(person.pageId)} />}>Page</Button>}
                </div>
                <Remembered items={person.memories} />
              </li>
            ))}
          </List>
        </div>
      )}
    </Section>
  );
}

/** What Perry may share with one person, saved as you type; Done or Esc puts it away once it is saved. */
function Brief({ id, name, brief, save, onDone }: { id: string; name: string; brief: string; save: (brief: string) => Promise<unknown>; onDone: () => void }) {
  const text = useAutosave({ draftKey: `contact.${id}`, saved: brief, save });
  const done = () => void text.flush().then((ok) => { if (ok) onDone(); });
  return (
    <div className="mt-2 grid gap-2">
      <Textarea value={text.value} rows={3} autoFocus aria-label={`What Perry may share with ${name}`} placeholder={`What Perry may share with ${name}, like “my gym times”`} {...text.field}
        onChange={(event) => text.change(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) { event.preventDefault(); done(); } }} />
      <div className="flex items-center justify-end gap-3">
        <SaveStatus state={text.state} onRetry={() => void text.flush()} className="flex-1" />
        <Button variant="ghost" size="sm" onClick={done}>Done</Button>
      </div>
    </div>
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
