/**
 * The Board's rows, one kind of work each, in T3 Code's grouped-list look (src/t3: ListSection's header and surface)
 * with its thread rows' anatomy (features/threads/thread-list-v2-items.tsx): a symbol for what kind of thing it is,
 * the title first, where it stands under it in its colour, then a line of detail, and a spinner at the end of a row
 * that is working. What a row says follows the desktop's Board cards (components/dashboard/screens/board.tsx,
 * board-card.tsx): the question in a sentence, a failure's reason, else where it stands.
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
import { computerName } from "~/perry/server";
import { AppActivityIndicator } from "~/t3/components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { cn } from "~/t3/lib/cn";
import { MOBILE_SHAPE } from "~/t3/lib/designTokens";
import { Action } from "./button";
import type { Missed, Need, Work } from "./lanes";
import { FADE_IN, haptic, useSteady } from "./motion";
import { atWords, duration, took, useMinute, useSecond } from "./tick";

/**
 * A lane: its name and count, then its rows on one grouped surface, as T3's ListSection draws a section. It fades in
 * where it lands (motion.tsx: what goes collapses, so nothing slides over anything else). No count once nothing in it
 * is left to do.
 */
export function Lane({ id, title, count, children }: { id: string; title: string; count: number; children: ReactNode }) {
  return (
    <Animated.View testID={`lane-${id}`} entering={FADE_IN} className="gap-2">
      <View accessible accessibilityRole="header" accessibilityLabel={count ? `${title}, ${count}` : title} className="flex-row items-center gap-2 px-2 android:px-4">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">{title}</Text>
        {count ? <Text textRole="footnote" className="tabular-nums text-foreground-tertiary">{count}</Text> : null}
      </View>
      <View className="overflow-hidden border-continuous bg-grouped-card" style={{ borderRadius: MOBILE_SHAPE.group.ios }}>{children}</View>
    </Animated.View>
  );
}

/** One row's place in a lane, under a hairline inset past the symbol, as T3's rows divide, unless it is the first. */
export function Slot({ first, children }: { first: boolean; children: ReactNode }) {
  return (
    <Animated.View entering={FADE_IN}>
      {first ? null : <View className="ml-[46px] h-px bg-border-subtle" />}
      {children}
    </Animated.View>
  );
}

/** The symbol at a row's start: what kind of thing it is, in the row's colour where it waits on you. */
function Mark({ name, tone = "muted" }: { name: AppSymbolName; tone?: Tone }) {
  return (
    <View className="size-6 items-center justify-center">
      <SymbolView name={name} size={19} type="monochrome" weight="regular"
        tintColorClassName={tone === "warning" ? "accent-warning-foreground" : tone === "danger" ? "accent-danger-foreground" : tone === "primary" ? "accent-primary-text" : "accent-icon-muted"} />
    </View>
  );
}

/** How long "Opens when Perry is back" stays under a row tapped offline. */
const OFFLINE_NOTE_MS = 3000;

/**
 * A row that opens something: its symbol, then what it says, and a spinner at the end while it works. `offline`: what
 * it opens needs Perry, so the row is dimmed and a tap says it opens when Perry is back rather than doing nothing.
 */
function Tap({ label, onPress, offline, mark, busy, children, testID }: { label: string; onPress: () => void; offline?: boolean; mark: ReactNode; busy?: boolean; children: ReactNode; testID?: string }) {
  const [told, setTold] = useState(false);
  useEffect(() => {
    if (!told) return;
    const timer = setTimeout(() => setTold(false), OFFLINE_NOTE_MS);
    return () => clearTimeout(timer);
  }, [told]);
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={offline ? `${label}. Opens when Perry is back` : label} onPress={offline ? () => setTold(true) : onPress}
      className="min-h-16 flex-row items-start gap-3 px-4 py-3.5 active:bg-row-hover">
      <View className={cn("flex-row items-start gap-3 pt-px", offline && "opacity-50")}>{mark}</View>
      <View className={cn("min-w-0 flex-1 gap-1", offline && "opacity-50")}>
        {children}
        {told ? <Text accessibilityLiveRegion="polite" className="text-xs text-foreground-muted">Opens when Perry is back.</Text> : null}
      </View>
      {busy && !offline ? <View className="pt-0.5"><AppActivityIndicator size="small" colorClassName="accent-primary-text" style={{ transform: [{ scale: 0.75 }] }} /></View> : null}
    </Pressable>
  );
}

type Tone = "muted" | "warning" | "danger" | "primary";

/** The line under a row's title: what kind of thing it is and where it stands, or where it waits, in its colour. */
function Kicker({ children, tone = "muted", tabular = false }: { children: ReactNode; tone?: Tone; tabular?: boolean }) {
  return (
    <Text numberOfLines={1} className={cn("font-t3-medium text-sm", tabular && "tabular-nums",
      tone === "warning" ? "text-warning-foreground" : tone === "danger" ? "text-danger-foreground" : tone === "primary" ? "text-primary-text" : "text-foreground-muted")}>
      {children}
    </Text>
  );
}

const Title = ({ children, lines = 2 }: { children: ReactNode; lines?: number }) => <Text numberOfLines={lines} className="font-t3-medium text-base text-foreground">{children}</Text>;
const Line = ({ children, lines = 1 }: { children: ReactNode; lines?: number }) => <Text numberOfLines={lines} className="text-sm text-foreground-tertiary">{children}</Text>;

/** Who did it: "Claude on studio-mac", or just the engine. */
export function holderWords(holder: Work["holder"]): string | undefined {
  if (!holder?.engine && !holder?.machine) return undefined;
  const engine = holder.engine ? ENGINE_LABELS[holder.engine] ?? holder.engine : undefined;
  const machine = holder.machine && computerName(holder.machine);
  return engine ? `${engine}${machine ? ` on ${machine}` : ""}` : machine;
}

const workHref = (id: string) => ({ pathname: "/work/[id]" as const, params: { id } });
/** A chat opened from the Board goes back to it, and settles in place. */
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
  const open = () => approval.chat && !brain && !approval.reviewRequired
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
      haptic.warning();
      setWarning(outcome.text);
      setAnswering(null);
    }
  };

  if (settled) {
    return (
      <View testID="board-approval-settled" accessibilityLiveRegion="polite" className="min-h-14 flex-row items-center gap-3 px-4 py-3">
        <View className="size-6 items-center justify-center"><SymbolView name="checkmark.circle.fill" size={19} tintColorClassName="accent-primary-text" type="monochrome" /></View>
        <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground">{settled}</Text>
      </View>
    );
  }
  const label = yesLabel(approval);
  return (
    <View testID="board-approval" accessibilityLabel={what} className={cn("gap-1 pb-3.5", focused && "border-2 border-primary")} style={focused ? { borderRadius: MOBILE_SHAPE.group.ios } : undefined}>
      <Tap label={`${what}${approval.chat ? `, in ${approval.chat.title}` : ""}. Open`} offline={disconnected} onPress={open} mark={<Mark name={brain ? "brain" : "exclamationmark.shield"} tone="warning" />}>
        <Title>{what}</Title>
        <Kicker tone="warning">{brain ? "Change to Brain" : approval.chat ? `Approval · ${approval.chat.title}` : "Approval"}</Kicker>
        {brain
          ? <Line>{approval.title}{approval.proposal?.page ? ` · ${approval.proposal.page.title}` : ""}</Line>
          : <Text numberOfLines={1} ellipsizeMode="middle" selectable className="font-mono text-sm text-foreground">{approval.title}</Text>}
      </Tap>
      {brain ? null : (
        <View className="gap-2.5 pl-[46px] pr-4">
          <View className="flex-row gap-2">
            <View className="flex-1"><Action fullWidth label="Decline" disabled={answering !== null || offline} onPress={() => void answer("decline")} /></View>
            <View className="flex-1"><Action fullWidth label={approval.reviewRequired ? "Review" : label} tone="primary" disabled={answering !== null || offline}
              onPress={approval.reviewRequired ? open : () => void answer("approve")} /></View>
          </View>
          {sending ? <Text accessibilityLiveRegion="polite" className="text-xs text-foreground-muted">Sending your answer…</Text> : null}
          {warning ? <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{warning}</Text> : null}
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: details }} onPress={() => setDetails(!details)} hitSlop={6} className="min-h-8 flex-row items-center gap-1 self-start active:opacity-70">
            <Text className="font-t3-medium text-sm text-foreground-muted">Details</Text>
            <SymbolView name={details ? "chevron.up" : "chevron.down"} size={11} tintColorClassName="accent-icon-muted" type="monochrome" weight="semibold" />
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
      <Tap testID="board-question" label={`${kicker}: ${need.question}. Open the chat`} onPress={() => router.push(chatHref(need.chatId, { question: need.questionId }))} mark={<Mark name="questionmark.bubble" tone="warning" />}>
        <Title lines={3}>{need.question}</Title>
        <Kicker tone="warning">{kicker}</Kicker>
      </Tap>
    );
  }
  if (need.kind === "task-question") {
    const kicker = joined("Question", need.count ? `asked ${need.count} times` : undefined, waitingFor(need.at, now));
    return (
      <Tap testID="board-task-question" label={`${kicker}, ${need.where}: ${need.question}. Answer`} offline={offline}
        onPress={() => router.push({ pathname: "/ask/[id]", params: { id: `question:${need.taskId}` } })} mark={<Mark name="questionmark.bubble" tone="warning" />}>
        <Title>{need.where}</Title>
        <Kicker tone="warning">{kicker}</Kicker>
        <Line lines={3}>{need.question}</Line>
      </Tap>
    );
  }
  return (
    <Tap testID="board-review" label={`Ready for review: ${need.work.title}`} offline={offline} onPress={() => router.push(workHref(need.work.id))} mark={<Mark name="checkmark.circle" tone="primary" />}>
      <Title>{need.work.title}</Title>
      <Kicker tone="primary">Ready for review</Kicker>
      {need.work.now ? <Line lines={2}>{need.work.now}</Line> : null}
    </Tap>
  );
});

// --- Working, Up next, Done today, Failed --------------------------------------------------------------------------

const NOUN: Record<Work["kind"], string> = { chat: "Chat", task: "Task", job: "Schedule", heartbeat: "Schedule", watch: "Page watch", goal: "Goal", agent: "Agent" };
/** Each kind's symbol, as T3's rows mark a thread's kind. */
const SYMBOL: Record<Work["kind"], AppSymbolName> = { chat: "bubble.left", task: "checkmark.circle", job: "calendar.badge.clock", heartbeat: "calendar.badge.clock", watch: "eye", goal: "target", agent: "robot" };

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
    <Tap testID={`board-work-${lane}`} label={joined(work.title, status, line, lane === "working" ? by : undefined)} offline={offline} onPress={() => router.push(workHref(work.id))}
      mark={<Mark name={lane === "failed" ? "exclamationmark.circle" : lane === "done" ? "checkmark.circle.fill" : SYMBOL[work.kind]} tone={lane === "failed" ? "danger" : "muted"} />} busy={working}>
      <Title>{work.title}</Title>
      <Kicker tone={tone} tabular={working}>{status}</Kicker>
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
    <View testID="board-missed" className="gap-2.5 px-4 py-3.5">
      <View className="flex-row items-start gap-3">
        <Mark name="calendar.badge.clock" tone="warning" />
        <View className="min-w-0 flex-1 gap-1">
          <Title>{missed.name}</Title>
          <Kicker tone="warning">{`Missed while paused · ${missed.stopped ? "stopped" : "due"} ${missed.when}${missed.runs > 1 ? ` · ${missed.runs} times` : ""}`}</Kicker>
        </View>
      </View>
      <View className="flex-row gap-2 pl-9">
        <View className="flex-1"><Action fullWidth label="Skip" disabled={busy || offline} onPress={() => act(() => skip({ key, id: missed.id as Id<"jobs"> }))} /></View>
        <View className="flex-1"><Action fullWidth label="Run now" tone="primary" disabled={busy || offline} onPress={() => act(runNow)} /></View>
      </View>
      {error ? <Text accessibilityRole="alert" className="pl-9 text-sm text-danger-foreground">{error}</Text> : null}
    </View>
  );
});
