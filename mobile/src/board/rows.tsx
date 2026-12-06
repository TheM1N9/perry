/**
 * The Board's rows, one kind of work each, in T3 Code's grouped-list look (src/t3: ListSection, ListRowLayout):
 * a lane's header with its count, then its rows on one grouped surface. What a row says follows the desktop's Board
 * cards (components/dashboard/screens/board.tsx, board-needs.tsx): the question in a sentence, a failure's reason,
 * else where it stands.
 */
import { router, useIsFocused } from "expo-router";
import { memo, useEffect, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import Animated from "react-native-reanimated";
import { useConvex, useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { PendingApproval } from "@/convex/approvals";
import { ENGINE_LABELS } from "@/convex/lib/engines";
import { errorText } from "@/lib/format";
import { decide, type Outcome } from "~/needs-you/decide";
import { APPROVAL_ASKS } from "~/needs-you/approvals";
import { usePerry } from "~/perry/provider";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { cn } from "~/t3/lib/cn";
import { Action } from "./button";
import type { Missed, Need, Work } from "./lanes";
import { FADE_IN, haptic, useSteady } from "./motion";
import { atWords, duration, took, useMinute, useSecond } from "./tick";

/**
 * A lane: its name and count, then its rows on one grouped surface. It fades in where it lands (motion.tsx: what goes
 * collapses, so nothing slides over anything else). No count once nothing in it is left to do.
 */
export function Lane({ id, title, count, children }: { id: string; title: string; count: number; children: ReactNode }) {
  return (
    <Animated.View testID={`lane-${id}`} entering={FADE_IN} className="gap-2">
      <View accessible accessibilityRole="header" accessibilityLabel={count ? `${title}, ${count}` : title} className="flex-row items-center gap-2 px-2">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">{title}</Text>
        {count ? <Text textRole="footnote" className="tabular-nums text-foreground-muted">{count}</Text> : null}
      </View>
      <View className="overflow-hidden rounded-[20px] bg-grouped-card">{children}</View>
    </Animated.View>
  );
}

/** One row's place in a lane, under a divider unless it is the first. It fades in where it lands. */
export function Slot({ first, children }: { first: boolean; children: ReactNode }) {
  return <Animated.View entering={FADE_IN} className={cn(!first && "border-t border-separator")}>{children}</Animated.View>;
}

/** How long "Opens when Perry is back" stays under a row tapped offline. */
const OFFLINE_NOTE_MS = 3000;

/**
 * A row that opens something. `offline`: what it opens needs Perry, so the row is dimmed, has no chevron, and a tap
 * says it opens when Perry is back rather than doing nothing.
 */
function Tap({ label, onPress, offline, children, testID }: { label: string; onPress: () => void; offline?: boolean; children: ReactNode; testID?: string }) {
  const [told, setTold] = useState(false);
  useEffect(() => {
    if (!told) return;
    const timer = setTimeout(() => setTold(false), OFFLINE_NOTE_MS);
    return () => clearTimeout(timer);
  }, [told]);
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={offline ? `${label}. Opens when Perry is back` : label} onPress={offline ? () => setTold(true) : onPress}
      className="min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-row-hover">
      <View className={cn("min-w-0 flex-1 gap-1", offline && "opacity-60")}>
        {children}
        {told ? <Text accessibilityLiveRegion="polite" className="text-xs text-foreground-muted">Opens when Perry is back.</Text> : null}
      </View>
      {offline ? null : <SymbolView name="chevron.right" size={14} tintColorClassName="accent-foreground-muted" type="monochrome" weight="semibold" />}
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
/** A chat opened from the Board goes back to it, and says so. */
const chatHref = (id: string, focus: { approval: string } | { question: string }) => ({ pathname: "/chat/[id]" as const, params: { id, from: "board", ...focus } });

// --- Needs you ----------------------------------------------------------------------------------------------------

type Choice = "approve" | "decline" | "always";

/** The label on an approval's yes. */
export const yesLabel = (approval: PendingApproval) => approval.proposal ? "Apply change" : approval.kind === "write" || approval.kind === "file" ? "Allow this write once" : "Allow once";
export const approvalWhat = (approval: PendingApproval) => `${approval.runner} wants to ${APPROVAL_ASKS[approval.kind]}`;

/** What an approval would do, past its first line: folder, paths, details, the reviewer and when it is declined. */
export function ApprovalDetails({ approval }: { approval: PendingApproval }) {
  return (
    <View className="gap-2">
      {approval.cwd ? <Field label="Working folder"><Text selectable className="font-mono text-sm text-foreground">{approval.cwd}</Text></Field> : null}
      {approval.paths?.length ? <Field label="Affected paths">{approval.paths.map((path, index) => <Text key={`${index}:${path}`} selectable className="font-mono text-sm text-foreground">{path}</Text>)}</Field> : null}
      {approval.detail ? <Text selectable className="text-sm text-foreground-secondary">{approval.detail}</Text> : null}
      {approval.review ? <Text className="text-sm text-foreground">Reviewer: {approval.review.verdict}. <Text className="text-foreground-muted">{approval.review.reason}</Text></Text> : null}
      {/* The server's time, not a countdown on the phone's clock (E22). */}
      <Text className="text-xs text-foreground-muted">Unanswered, it is declined {atWords(approval.expiresAt)}.</Text>
    </View>
  );
}

/**
 * An approval, answered where it is listed: what Perry wants in a line, the command with its middle cut when long,
 * Decline and Allow once. Its folder, the reviewer and Always allow are under Details. A change to Brain opens to
 * be read whole first. The row opens the approval's chat, where it docks, or its sheet when it has none.
 *
 * Answered, it turns into one line saying what became of it (`settled`), and the Board takes it away a moment later.
 * The Board holds the row from the moment the answer leaves (`onAnswering`), as Perry's list may drop it before the
 * answer comes back; an answer that did not get through lets it go (`onFailed`) and stays on the row, to try again.
 * `disconnected`: offline, so opening it says it opens when Perry is back; `offline` also covers a Board not yet live.
 */
export const ApprovalRow = memo(function ApprovalRow({ approval, offline, disconnected, focused, settled, onAnswering, onSettled, onFailed }: {
  approval: PendingApproval; offline: boolean; disconnected: boolean; focused?: boolean; settled?: string;
  onAnswering: (approval: PendingApproval) => void; onSettled: (approval: PendingApproval, outcome: Outcome) => void; onFailed: (approval: PendingApproval) => void;
}) {
  const client = useConvex();
  const { key } = usePerry().session!.server;
  const [answering, setAnswering] = useState<Choice | null>(null);
  const [warning, setWarning] = useState("");
  const [details, setDetails] = useState(false);
  const sending = useSteady(answering !== null);
  const brain = Boolean(approval.proposal);
  const what = approvalWhat(approval);
  const open = () => approval.chat && !brain
    ? router.push(chatHref(approval.chat.id, { approval: approval.id }))
    : router.push({ pathname: "/ask/[id]", params: { id: `approval:${approval.id}` } });

  const answer = async (choice: Choice) => {
    if (answering !== null || offline) return;
    setAnswering(choice);
    setWarning("");
    onAnswering(approval);
    if (choice === "decline") haptic.light();
    const outcome = await decide(client, key, approval, choice);
    if (outcome.tone === "quiet" || outcome.about) {
      if (outcome.tone === "quiet" && choice !== "decline") haptic.success();
      onSettled(approval, outcome);
    } else {
      onFailed(approval);
      setWarning(outcome.text);
      setAnswering(null);
    }
  };

  if (settled) {
    return (
      <View testID="board-approval-settled" accessibilityLiveRegion="polite" className="min-h-14 flex-row items-center gap-2 px-4 py-3">
        <SymbolView name="checkmark" size={14} tintColorClassName="accent-primary-text" type="monochrome" weight="semibold" />
        <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground">{settled}</Text>
      </View>
    );
  }
  const label = yesLabel(approval);
  return (
    <View testID="board-approval" accessibilityLabel={what} className={cn("gap-2.5 pb-3", focused && "border-2 border-primary rounded-[20px]")}>
      <Tap label={`${what}${approval.chat ? `, in ${approval.chat.title}` : ""}. Open`} offline={disconnected} onPress={open}>
        <Kicker tone="warning">{brain ? "Change to Brain" : approval.chat ? `Approval · ${approval.chat.title}` : "Approval"}</Kicker>
        <Title>{what}</Title>
        {brain
          ? <Line>{approval.title}{approval.proposal?.page ? ` · ${approval.proposal.page.title}` : ""}</Line>
          : <Text numberOfLines={1} ellipsizeMode="middle" selectable className="font-mono text-sm text-foreground">{approval.title}</Text>}
      </Tap>
      {brain ? null : (
        <View className="gap-2.5 px-4">
          <View className="flex-row gap-2">
            <View className="flex-1"><Action fullWidth label="Decline" disabled={answering !== null || offline} onPress={() => void answer("decline")} /></View>
            <View className="flex-1"><Action fullWidth label={label} tone="primary" disabled={answering !== null || offline} onPress={() => void answer("approve")} /></View>
          </View>
          {sending ? <Text accessibilityLiveRegion="polite" className="text-xs text-foreground-muted">Sending your answer…</Text> : null}
          {warning ? <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{warning}</Text> : null}
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: details }} onPress={() => setDetails(!details)} hitSlop={6} className="min-h-8 flex-row items-center gap-1 self-start active:opacity-70">
            <Text className="text-sm text-foreground-muted">Details</Text>
            <SymbolView name={details ? "chevron.up" : "chevron.down"} size={11} tintColorClassName="accent-foreground-muted" type="monochrome" />
          </Pressable>
          {details ? (
            <View className="gap-2">
              <ApprovalDetails approval={approval} />
              {approval.alwaysAllow ? (
                <View className="gap-1.5">
                  <Text className="text-xs text-warning-foreground">Always allow saves a rule for {approval.alwaysAllow}.</Text>
                  <Action fullWidth label="Always allow this rule" disabled={answering !== null || offline} onPress={() => void answer("always")} />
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
function waitingFor(at: number, now: number): string | undefined {
  const days = Math.floor((now - at) / 86_400_000);
  return days >= 1 ? `Waiting ${days} ${days === 1 ? "day" : "days"}` : undefined;
}

const joined = (...parts: Array<string | undefined>) => parts.filter(Boolean).join(" · ");

/** A question in a chat or a task's, or a result to review: each opens where it is answered. */
export const NeedRow = memo(function NeedRow({ need, offline }: { need: Exclude<Need, { kind: "approval" }>; offline: boolean }) {
  // How long it has waited moves on a minute at a time while the Board is seen.
  const now = useMinute(useIsFocused());
  if (need.kind === "chat-question") {
    const kicker = joined("Question", need.where ?? "Chat", waitingFor(need.at, now));
    return (
      <Tap testID="board-question" label={`${kicker}: ${need.question}. Open the chat`} onPress={() => router.push(chatHref(need.chatId, { question: need.questionId }))}>
        <Kicker tone="warning">{kicker}</Kicker>
        <Line lines={3}>{need.question}</Line>
      </Tap>
    );
  }
  if (need.kind === "task-question") {
    const kicker = joined("Question", need.count ? `asked ${need.count} times` : undefined, waitingFor(need.at, now));
    return (
      <Tap testID="board-task-question" label={`${kicker}, ${need.where}: ${need.question}. Answer`} offline={offline}
        onPress={() => router.push({ pathname: "/ask/[id]", params: { id: `question:${need.taskId}` } })}>
        <Kicker tone="warning">{kicker}</Kicker>
        <Title>{need.where}</Title>
        <Line lines={3}>{need.question}</Line>
      </Tap>
    );
  }
  return (
    <Tap testID="board-review" label={`Ready for review: ${need.work.title}`} offline={offline} onPress={() => router.push(workHref(need.work.id))}>
      <Kicker tone="primary">Ready for review</Kicker>
      <Title>{need.work.title}</Title>
      {need.work.now ? <Line lines={2}>{need.work.now}</Line> : null}
    </Tap>
  );
});

// --- Working, Up next, Done today, Failed --------------------------------------------------------------------------

const NOUN: Record<Work["kind"], string> = { chat: "Chat", task: "Task", job: "Schedule", heartbeat: "Schedule", watch: "Page watch", goal: "Goal", agent: "Agent" };

/**
 * A piece of work: its name, where it stands (live while it works), and the step it is on or how it ended. Its
 * spoken label says the same, the time included; only a working row ticks, and only while the Board is seen.
 */
export const WorkRow = memo(function WorkRow({ work, lane, offline }: { work: Work; lane: "working" | "next" | "done" | "failed"; offline: boolean }) {
  const by = holderWords(work.holder);
  const working = lane === "working" && work.status === "working";
  const time = useSecond(useIsFocused() && working);
  const noun = NOUN[work.kind];
  const status = lane === "failed" ? `${noun} · ${work.label}`
    : working ? `${noun} · Working for ${duration(Math.max(0, time - work.startedAt))}`
      : lane === "working" ? `${noun} · ${work.label}`
        : lane === "next" ? `${noun} · ${nextWords(work)}`
          : `${noun} · ${work.label}${took(work.startedAt, work.finishedAt)}`;
  const tone = lane === "failed" ? "danger" : working ? "primary" : lane === "working" ? "warning" : "muted";
  const line = lane === "failed" ? work.fix?.reason ?? work.now : work.now;
  return (
    <Tap testID={`board-work-${lane}`} label={joined(work.title, status, line, lane === "working" ? by : undefined)} offline={offline} onPress={() => router.push(workHref(work.id))}>
      <Text numberOfLines={1} className={cn("font-t3-medium text-xs", working && "tabular-nums",
        tone === "danger" ? "text-danger-foreground" : tone === "primary" ? "text-primary-text" : tone === "warning" ? "text-warning-foreground" : "text-foreground-muted")}>{status}</Text>
      <Title>{work.title}</Title>
      {line ? <Line lines={lane === "failed" ? 2 : 1}>{line}</Line> : null}
      {by && lane === "working" ? <Text numberOfLines={1} className="text-xs text-foreground-muted">{by}</Text> : null}
    </Tap>
  );
});

/** When it starts: a schedule's time ("Runs tomorrow at 2:30 AM"), a task's place in line, or what it waits for. */
export function nextWords(work: Pick<Work, "nextAt" | "inLine" | "label" | "status">): string {
  if (work.status === "blocked") return work.label;
  if (work.nextAt !== undefined) return `Runs ${atWords(work.nextAt)}`;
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
  const runNow = async () => {
    // False: it no longer waits (run or skipped elsewhere); the Board drops it when Perry's list says so.
    if (!await run({ key, id: missed.id as Id<"jobs"> })) throw new Error("It isn't waiting any more: it was run or skipped already.");
  };
  return (
    <View testID="board-missed" className="gap-2.5 px-4 py-3">
      <View className="gap-1">
        <Kicker tone="warning">{`Missed while paused · ${missed.stopped ? "stopped" : "due"} ${missed.when}${missed.runs > 1 ? ` · ${missed.runs} times` : ""}`}</Kicker>
        <Title>{missed.name}</Title>
      </View>
      <View className="flex-row gap-2">
        <View className="flex-1"><Action fullWidth label="Skip" disabled={busy || offline} onPress={() => act(() => skip({ key, id: missed.id as Id<"jobs"> }))} /></View>
        <View className="flex-1"><Action fullWidth label="Run now" tone="primary" disabled={busy || offline} onPress={() => act(runNow)} /></View>
      </View>
      {error ? <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{error}</Text> : null}
    </View>
  );
});
