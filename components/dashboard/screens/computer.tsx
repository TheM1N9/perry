"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { ComputeView } from "@/convex/dashboard";
import { errorText, plural } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ActionButton, EmptyState, List, ListSkeleton, RelativeTime, Section, StatusBadge, TextTip, type Tone } from "../common";

/**
 * Settings → Devices: the computers Perry works on. Each one runs an engine
 * for Perry's turns and asks before it acts, as the chat's access says.
 * Nothing here listens on a port: every runner dials out, so none can be
 * reached from the internet. What one asks and waits on is in Needs you; its
 * rules and its record are in Settings.
 */
export function Computers() {
  const { dashboardKey } = useSession();
  const compute = useQuery(api.dashboard.getCompute, { key: dashboardKey });
  const [showRevoked, setShowRevoked] = useState(false);
  const active = compute?.runners.filter((runner) => !runner.revoked) ?? [];
  const revoked = compute?.runners.filter((runner) => runner.revoked) ?? [];

  return (
    <Section title="Connected computers" tip="The computers Perry can work on. Each one dials out, so none is open to the internet.">
      {compute === undefined ? <ListSkeleton rows={2} /> : active.length === 0
        ? <EmptyState title={compute.runners.length ? "Every computer here was revoked" : "No computer connected"}>In the Perry app’s menu, choose Troubleshooting, then Restart Perry.</EmptyState>
        : <List label="Computers">{[...active, ...(showRevoked ? revoked : [])].map((runner) => <RunnerRow key={runner.id} runner={runner} />)}</List>}
      {revoked.length > 0 && active.length > 0 && (
        <Button variant="link" size="sm" className="mt-2 px-0 text-muted-foreground" aria-expanded={showRevoked} onClick={() => setShowRevoked(!showRevoked)}>
          {showRevoked ? "Hide revoked computers" : `Show ${plural(revoked.length, "revoked computer")}`}
        </Button>
      )}
    </Section>
  );
}

function RunnerRow({ runner }: { runner: ComputeView["runners"][number] }) {
  const { dashboardKey } = useSession();
  const revoke = useMutation(api.dashboard.revokeRunner);
  const state: { tone: Tone; label: string } = runner.revoked ? { tone: "danger", label: "Revoked" } : runner.online ? { tone: "success", label: "Online" } : { tone: "neutral", label: "Offline" };

  return (
    <li className={cn("flex flex-col gap-4 py-4 sm:flex-row sm:items-start", runner.revoked && "opacity-60")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-2">
          <h3 className="font-medium">{runner.name}</h3>
          <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
        </div>
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span>{runner.platform ?? "Unknown system"}</span>
          {runner.workdir && <TextTip tip={runner.workdir} className="max-w-full truncate font-mono text-xs leading-5">{runner.workdir}</TextTip>}
          {runner.lastSeenAt && <span>Seen <RelativeTime at={runner.lastSeenAt} /></span>}
        </p>
        {!runner.revoked && !runner.online && <p className="mt-1 text-xs text-muted-foreground">Open Perry on that computer.</p>}
      </div>
      {!runner.revoked && (
        <ActionButton variant="ghost" size="sm" className="shrink-0 text-muted-foreground hover:text-destructive" action={() => revoke({ key: dashboardKey, runnerId: runner.id })} success={`${runner.name} can no longer run anything.`}
          confirm={{ title: `Revoke ${runner.name}?`, body: "Its next request is refused and it stops getting work. To use it again, connect it again.", label: "Revoke" }}>
          Revoke
        </ActionButton>
      )}
    </li>
  );
}

/** Settings → Approval rules: the requests a computer may run without asking, and asking on Telegram too. */
export function ApprovalRules() {
  const { dashboardKey } = useSession();
  const telegram = useQuery(api.dashboard.getCompute, { key: dashboardKey })?.telegramApprovals;
  const rules = useQuery(api.approvals.rules, { key: dashboardKey });
  // Removed on the server at once, not after an Undo window: a rule waiting to be deleted would still allow requests.
  const deleteRule = useMutation(api.approvals.deleteRule).withOptimisticUpdate((store, args) => {
    const current = store.getQuery(api.approvals.rules, { key: args.key });
    if (current) store.setQuery(api.approvals.rules, { key: args.key }, current.filter((rule) => rule.id !== args.id));
  });
  const setTelegram = useMutation(api.dashboard.setTelegramApprovals).withOptimisticUpdate((store, args) => {
    const current = store.getQuery(api.dashboard.getCompute, { key: args.key });
    if (current) store.setQuery(api.dashboard.getCompute, { key: args.key }, { ...current, telegramApprovals: { ...current.telegramApprovals, enabled: args.enabled } });
  });

  return (
    <Section title="Always allowed" tip="Rules cover only the action and location you chose. After reading outside content, Perry can still use a Gmail rule to mark the message IDs you specified as read.">
      {telegram?.ownerOnTelegram && (
        <label className="mb-4 flex cursor-pointer items-start justify-between gap-4">
          <span className="text-sm font-medium">Ask me on Telegram too</span>
          <Switch checked={telegram.enabled} onCheckedChange={(enabled) => void setTelegram({ key: dashboardKey, enabled })
            .then(() => toast.success(enabled ? "Requests come to Telegram too." : "Requests stay in the dashboard and terminal."), (cause) => toast.error(errorText(cause)))} />
        </label>
      )}
      {rules === undefined && <ListSkeleton rows={2} />}
      {rules?.length === 0 && <EmptyState title="No saved rules" />}
      {rules && rules.length > 0 && (
        <List label="Rules">
          {rules.map((rule) => (
            <li key={rule.id} className="flex items-start gap-4 py-4">
              <div className="min-w-0 flex-1">
                <StatusBadge tone={rule.kind === "learned" ? "success" : "neutral"}>{rule.kind === "learned" ? "Learned" : "Manual"}</StatusBadge>
                {rule.command && <code className="mt-1.5 block font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{rule.command}</code>}
                <p className="mt-1.5 text-sm [overflow-wrap:anywhere]">{rule.description}</p>
                <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  <span>{rule.runner}</span>
                  <time dateTime={new Date(rule.createdAt).toISOString()}>{new Date(rule.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</time>
                  <span className="nums">Approved {plural(rule.approvals, "time")}</span>
                  <span className="nums">Used {plural(rule.uses, "time")}</span>
                  {rule.lastUsedAt && <span>last <RelativeTime at={rule.lastUsedAt} /></span>}
                </p>
              </div>
              {/* No question and no Undo: taking a permission away is the safe direction, and Always allow saves it again. */}
              <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground hover:text-destructive"
                onClick={() => void deleteRule({ key: dashboardKey, id: rule.id })
                  .then(() => toast.success("Rule revoked."), (cause) => toast.error(errorText(cause)))}>
                Revoke
              </Button>
            </li>
          ))}
        </List>
      )}
    </Section>
  );
}

const BY: Record<string, string> = {
  terminal: "You, in the terminal",
  dashboard: "You, from the dashboard",
  phone: "You, on your phone",
  desktop: "You, in the desktop app",
  telegram: "You, on Telegram",
  whatsapp: "You, on WhatsApp",
  timeout: "Nobody answered in time",
  rule: "A saved rule",
  reviewer: "The reviewer",
  trust: "Trusted computer",
};
const STATUS: Record<string, { tone: Tone; label: string }> = {
  approved: { tone: "success", label: "Approved" },
  auto: { tone: "success", label: "Allowed" },
  declined: { tone: "danger", label: "Declined" },
  expired: { tone: "warning", label: "Expired" },
};

/** Settings → Access & approvals: what each computer asked, and who let it or stopped it. */
export function RecentRequests() {
  const { dashboardKey } = useSession();
  const recent = useQuery(api.approvals.recent, { key: dashboardKey });
  return (
    <Section title="Recent requests">
      {recent === undefined && <ListSkeleton rows={2} />}
      {recent?.length === 0 && <EmptyState title="No requests yet" />}
      {recent && recent.length > 0 && (
        <List label="Recent requests">
          {recent.map((item) => {
            const status = STATUS[item.status] ?? { tone: "neutral" as Tone, label: item.status };
            return (
              <li key={item.id} className="flex items-start gap-4 py-3">
                <div className="min-w-0 flex-1">
                  <TextTip tip={<code className="font-mono">{item.title}</code>} className="block truncate"><code className="font-mono text-xs">{item.title}</code></TextTip>
                  <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                    <span>{item.runner}</span>
                    <RelativeTime at={item.createdAt} />
                    {item.decidedBy && <span>{BY[item.decidedBy] ?? item.decidedBy}</span>}
                  </p>
                  {item.effect && <p className="mt-1 text-xs text-pretty text-muted-foreground">{item.effect}</p>}
                  {item.review && <p className="mt-1 text-xs text-pretty text-muted-foreground">Reviewer: {item.review.verdict}. {item.review.reason}</p>}
                </div>
                <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
              </li>
            );
          })}
        </List>
      )}
    </Section>
  );
}
