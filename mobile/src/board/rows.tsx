/**
 * The Board's rows, one kind of work each, in T3 Code's grouped-list look (src/t3: ListSection, ListRowLayout):
 * a lane's header with its count, then its rows on one grouped surface. What a row says follows the desktop's Board
 * cards (components/dashboard/screens/board.tsx, board-needs.tsx): the question in a sentence, a failure's reason,
 * else where it stands.
 */
import { router } from "expo-router";
import { memo, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import Animated from "react-native-reanimated";
import { useConvex, useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { PendingApproval } from "@/convex/approvals";
import { ENGINE_LABELS } from "@/convex/lib/engines";
import { errorText } from "@/lib/format";
import { dueLabel } from "@/lib/when";
import { decide } from "~/needs-you/decide";
import { KIND } from "~/needs-you/approvals";
import { serverNow } from "~/perry/clock";
import { usePerry } from "~/perry/provider";
import { usePush } from "~/push/push";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { Button } from "~/t3/components/ui/Button";
import { cn } from "~/t3/lib/cn";
import type { Missed, Need, Work } from "./lanes";
import { haptic, ROW_EXIT, ROW_LAYOUT, useSteady } from "./motion";
import { duration, Elapsed } from "./tick";

/** A lane: its name and count, then its rows on one grouped surface. */
export function Lane({ id, title, count, children }: { id: string; title: string; count: number; children: ReactNode }) {
  return (
    <View testID={`lane-${id}`} className="gap-2">
      <View accessible accessibilityRole="header" accessibilityLabel={`${title}, ${count}`} className="flex-row items-center gap-2 px-2">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">{title}</Text>
        <Text textRole="footnote" className="tabular-nums text-foreground-muted">{count}</Text>
      </View>
      <View className="overflow-hidden rounded-[20px] bg-grouped-card">{children}</View>
    </View>
  );
}

/** One row's place in a lane: it fades out when it leaves, and the lane closes the gap. */
export function Slot({ first, children }: { first: boolean; children: ReactNode }) {
  return <Animated.View exiting={ROW_EXIT} layout={ROW_LAYOUT} className={cn(!first && "border-t border-separator")}>{children}</Animated.View>;
}

function Tap({ label, onPress, disabled, children, testID }: { label: string; onPress: () => void; disabled?: boolean; children: ReactNode; testID?: string }) {
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: Boolean(disabled) }} disabled={disabled} onPress={onPress}
      className="min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-row-hover">
      <View className="min-w-0 flex-1 gap-1">{children}</View>
      <SymbolView name="chevron.right" size={14} tintColorClassName="accent-chevron" type="monochrome" weight="semibold" />
    </Pressable>
  );
}

/** The small word above a row's title: what kind of thing it is, or where it waits. */
function Kicker({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "warning" | "danger" | "primary" }) {
  return (
    <Text numberOfLines={1} className={cn("font-t3-medium text-xs",
      tone === "warning" ? "text-warning-foreground" : tone === "danger" ? "text-danger-foreground" : tone === "primary" ? "text-primary-text" : "text-foreground-muted")}>
      {children}
    </Text>
  );
}

const Title = ({ children }: { children: ReactNode }) => <Text numberOfLines={2} className="font-t3-medium text-base text-foreground">{children}</Text>;
const Line = ({ children, lines = 1 }: { children: ReactNode; lines?: number }) => <Text numberOfLines={lines} className="text-sm text-foreground-secondary">{children}</Text>;

/** Who did it: "Claude on studio-mac", or just the engine. */
export function holderWords(holder: Work["holder"]): string | undefined {
  if (!holder?.engine && !holder?.machine) return undefined;
  const engine = holder.engine ? ENGINE_LABELS[holder.engine] ?? holder.engine : undefined;
  return engine ? `${engine}${holder.machine ? ` on ${holder.machine}` : ""}` : holder.machine;
}

const workHref = (id: string) => ({ pathname: "/work/[id]" as const, params: { id } });

// --- Needs you ----------------------------------------------------------------------------------------------------

type Choice = "approve" | "decline" | "always";

/**
 * An approval, answered where it is listed: what Perry wants in a line, the command with its middle cut when long,
 * Decline and Allow once. Its folder, the reviewer and Always allow are under Details. A change to Brain opens to
 * be read whole first. The row opens the approval's chat, where it docks, or its sheet when it has none.
 */
export const ApprovalRow = memo(function ApprovalRow({ approval, offline, focused, onGone }: { approval: PendingApproval; offline: boolean; focused?: boolean; onGone: (id: string) => void }) {
  const client = useConvex();
  const { key } = usePerry().session!.server;
  const { say } = usePush();
  const [answering, setAnswering] = useState<Choice | null>(null);
  const [details, setDetails] = useState(false);
  const sending = useSteady(answering !== null);
  const brain = Boolean(approval.proposal);
  const what = `${approval.runner} wants to ${KIND[approval.kind]}`;
  const open = () => approval.chat && !brain
    ? router.push({ pathname: "/chat/[id]", params: { id: approval.chat.id, approval: approval.id } })
    : router.push({ pathname: "/ask/[id]", params: { id: `approval:${approval.id}` } });

  const answer = async (choice: Choice) => {
    if (answering !== null || offline) return;
    setAnswering(choice);
    if (choice === "decline") haptic.light();
    const outcome = await decide(client, key, approval, choice);
    if (outcome.tone === "quiet" && choice !== "decline") haptic.success();
    say(outcome);
    if (outcome.tone === "quiet" || outcome.about) onGone(approval.id);
    else setAnswering(null);
  };

  const label = approval.proposal ? "Apply change" : approval.kind === "write" || approval.kind === "file" ? "Allow this write once" : "Allow once";
  return (
    <View testID="board-approval" accessibilityLabel={what} className={cn("gap-2.5 pb-3", focused && "border-2 border-primary rounded-[20px]")}>
      <Tap label={`${what}${approval.chat ? `, in ${approval.chat.title}` : ""}. Open`} onPress={open}>
        <Kicker tone="warning">{brain ? "Change to Brain" : approval.chat ? `Approval · ${approval.chat.title}` : "Approval"}</Kicker>
        <Title>{what}</Title>
        {brain
          ? <Line>{approval.title}{approval.proposal?.page ? ` · ${approval.proposal.page.title}` : ""}</Line>
          : <Text numberOfLines={1} ellipsizeMode="middle" selectable className="font-mono text-sm text-foreground">{approval.title}</Text>}
      </Tap>
      {brain ? null : (
        <View className="gap-2.5 px-4">
          <View className="flex-row gap-2">
            <View className="flex-1"><Button fullWidth label="Decline" tone="secondary" disabled={answering !== null || offline} onPress={() => void answer("decline")} /></View>
            <View className="flex-1"><Button fullWidth label={label} accessibilityLabel={label} tone="primary" disabled={answering !== null || offline} onPress={() => void answer("approve")} /></View>
          </View>
          {sending ? <Text accessibilityLiveRegion="polite" className="text-xs text-foreground-muted">Sending your answer…</Text> : null}
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: details }} onPress={() => setDetails(!details)} hitSlop={6} className="min-h-8 flex-row items-center gap-1 self-start active:opacity-70">
            <Text className="text-sm text-foreground-muted">Details</Text>
            <SymbolView name={details ? "chevron.up" : "chevron.down"} size={11} tintColorClassName="accent-icon-subtle" type="monochrome" />
          </Pressable>
          {details ? (
            <View className="gap-2">
              {approval.cwd ? <Field label="Working folder"><Text selectable className="font-mono text-sm text-foreground">{approval.cwd}</Text></Field> : null}
              {approval.paths?.length ? <Field label="Affected paths">{approval.paths.map((path, index) => <Text key={`${index}:${path}`} selectable className="font-mono text-sm text-foreground">{path}</Text>)}</Field> : null}
              {approval.detail ? <Text selectable className="text-sm text-foreground-secondary">{approval.detail}</Text> : null}
              {approval.review ? <Text className="text-sm text-foreground">Reviewer: {approval.review.verdict}. <Text className="text-foreground-muted">{approval.review.reason}</Text></Text> : null}
              {/* The server's time, not a countdown on the phone's clock (E22). */}
              <Text className="text-xs text-foreground-muted">Unanswered, it is declined at {dueLabel(approval.expiresAt)}.</Text>
              {approval.alwaysAllow ? (
                <View className="gap-1.5">
                  <Text className="text-xs text-warning-foreground">Always allow saves a rule for {approval.alwaysAllow}.</Text>
                  <Button fullWidth label="Always allow this rule" disabled={answering !== null || offline} onPress={() => void answer("always")} />
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
});

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <View className="gap-0.5"><Text className="text-xs text-foreground-muted">{label}</Text>{children}</View>;
}

/** "Waiting 4 days" for a question left more than a day, as the desktop's Board says it; nothing for a fresh one. */
function waitingFor(at: number): string | undefined {
  const days = Math.floor((serverNow() - at) / 86_400_000);
  return days >= 1 ? `Waiting ${days} ${days === 1 ? "day" : "days"}` : undefined;
}

const joined = (...parts: Array<string | undefined>) => parts.filter(Boolean).join(" · ");

/** A question in a chat or a task's, or a result to review: each opens where it is answered. */
export const NeedRow = memo(function NeedRow({ need, offline }: { need: Exclude<Need, { kind: "approval" }>; offline: boolean }) {
  if (need.kind === "chat-question") {
    return (
      <Tap testID="board-question" label={`Question in ${need.where ?? "a chat"}: ${need.question}. Open the chat`}
        onPress={() => router.push({ pathname: "/chat/[id]", params: { id: need.chatId, question: need.questionId } })}>
        <Kicker tone="warning">{joined("Question", need.where ?? "Chat", waitingFor(need.at))}</Kicker>
        <Line lines={3}>{need.question}</Line>
      </Tap>
    );
  }
  if (need.kind === "task-question") {
    return (
      <Tap testID="board-task-question" label={`Question from ${need.where}: ${need.question}. Answer`} disabled={offline}
        onPress={() => router.push({ pathname: "/ask/[id]", params: { id: `question:${need.taskId}` } })}>
        <Kicker tone="warning">{joined("Question", need.count ? `asked ${need.count} times` : undefined, waitingFor(need.at))}</Kicker>
        <Title>{need.where}</Title>
        <Line lines={3}>{need.question}</Line>
      </Tap>
    );
  }
  return (
    <Tap testID="board-review" label={`Ready for review: ${need.work.title}`} onPress={() => router.push(workHref(need.work.id))}>
      <Kicker tone="primary">Ready for review</Kicker>
      <Title>{need.work.title}</Title>
      {need.work.now ? <Line lines={2}>{need.work.now}</Line> : null}
    </Tap>
  );
});

// --- Working, Up next, Done today, Failed --------------------------------------------------------------------------

const NOUN: Record<Work["kind"], string> = { chat: "Chat", task: "Task", job: "Schedule", heartbeat: "Schedule", watch: "Page watch", goal: "Goal", agent: "Agent" };

/** A piece of work: its name, where it stands (live while it works), and the step it is on or how it ended. */
export const WorkRow = memo(function WorkRow({ work, lane }: { work: Work; lane: "working" | "next" | "done" | "failed" }) {
  const by = holderWords(work.holder);
  const working = lane === "working" && work.status === "working";
  const status = lane === "failed" ? <Kicker tone="danger">{`${NOUN[work.kind]} · ${work.label === "Failed" ? "Failed" : work.label}`}</Kicker>
    : lane === "working" ? working
      ? <Elapsed since={work.startedAt} prefix={`${NOUN[work.kind]} · Working for`} numberOfLines={1} className="font-t3-medium text-xs tabular-nums text-primary-text" />
      : <Kicker tone="warning">{`${NOUN[work.kind]} · ${work.label}`}</Kicker>
      : lane === "next" ? <Kicker>{`${NOUN[work.kind]} · ${nextWords(work)}`}</Kicker>
        : <Kicker>{`${NOUN[work.kind]} · ${work.label}${work.finishedAt !== undefined ? ` · took ${duration(work.finishedAt - work.startedAt)}` : ""}`}</Kicker>;
  const line = lane === "failed" ? work.fix?.reason ?? work.now : work.now;
  return (
    <Tap testID={`board-work-${lane}`} label={`${work.title}, ${lane === "working" && working ? "working" : work.label}`} onPress={() => router.push(workHref(work.id))}>
      {status}
      <Title>{work.title}</Title>
      {line ? <Line lines={lane === "failed" ? 2 : 1}>{line}</Line> : null}
      {by && lane === "working" ? <Text numberOfLines={1} className="text-xs text-foreground-muted">{by}</Text> : null}
    </Tap>
  );
});

/** When it starts: a schedule's time, a task's place in line, or what it waits for. */
export function nextWords(work: Pick<Work, "nextAt" | "inLine" | "label" | "status">): string {
  if (work.status === "blocked") return work.label;
  if (work.nextAt !== undefined) return `Next ${dueLabel(work.nextAt)}`;
  if (work.inLine !== undefined) return work.inLine === 1 ? "Next in line" : `${work.inLine} in line`;
  return work.label;
}

/** A schedule that missed its run while Perry was paused: run it now, or let it go. */
export const MissedRow = memo(function MissedRow({ missed, offline }: { missed: Missed; offline: boolean }) {
  const { key } = usePerry().session!.server;
  const run = useMutation(api.pause.runMissedNow);
  const skip = useMutation(api.pause.skip);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const act = (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    action().catch((cause: unknown) => { setError(errorText(cause)); setBusy(false); });
  };
  return (
    <View testID="board-missed" className="gap-2.5 px-4 py-3">
      <View className="gap-1">
        <Kicker tone="warning">{`Missed while paused · ${missed.stopped ? "stopped" : "due"} ${missed.when}${missed.runs > 1 ? ` · ${missed.runs} times` : ""}`}</Kicker>
        <Title>{missed.name}</Title>
      </View>
      <View className="flex-row gap-2">
        <View className="flex-1"><Button fullWidth label="Skip" disabled={busy || offline} onPress={() => act(() => skip({ key, id: missed.id as Id<"jobs"> }))} /></View>
        <View className="flex-1"><Button fullWidth label="Run now" tone="primary" disabled={busy || offline} onPress={() => act(() => run({ key, id: missed.id as Id<"jobs"> }))} /></View>
      </View>
      {error ? <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{error}</Text> : null}
    </View>
  );
});
