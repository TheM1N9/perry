/**
 * What the Board asks in a sheet over itself: a blocked task's question (`question:<task id>`), and a change to Brain
 * or an approval with no chat (`approval:<id>`), read whole before it is answered. One flat form sized to what it
 * holds, kept above the keyboard as T3's FitSheet keeps its own (react-native-keyboard-controller). Answered, the
 * sheet closes; one that no longer waits says what became of it.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, ScrollView, useWindowDimensions, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { functionName } from "@/client/backend";
import { useConvex, useIsCurrent, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { PendingApproval } from "@/convex/approvals";
import type { BoardThread } from "@/convex/board";
import { Action } from "~/board/button";
import { haptic } from "~/board/motion";
import { ApprovalDetails, approvalWhat, yesLabel } from "~/board/rows";
import { Proposal } from "~/needs-you/approvals";
import { decide, describeSettled } from "~/needs-you/decide";
import { TASK_REPLIES, useTaskAnswer, type TaskQuestionItem } from "~/needs-you/questions";
import { usePerry } from "~/perry/provider";
import { useUnsent } from "~/perry/unsent";
import { usePush } from "~/push/push";
import { AppText as Text, AppTextInput } from "~/t3/components/ui/AppText";
import { ListRowLayout } from "~/t3/components/ui/ListRowLayout";
import { ListSection } from "~/t3/components/ui/ListSection";
import { RadioIndicator } from "~/t3/components/ui/RadioIndicator";
import { RowPressable } from "~/t3/components/ui/RowPressable";
import { SheetHeader } from "~/t3/components/ui/SheetHeader";
import { cn } from "~/t3/lib/cn";
import { MOBILE_SHAPE } from "~/t3/lib/designTokens";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function AskSheet() {
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const raw = id.slice(id.indexOf(":") + 1);
  const { height } = useWindowDimensions();
  // On iOS the sheet fits what it holds (_layout.tsx), so the form is never stretched; elsewhere it fills the modal.
  const fits = Platform.OS === "ios";
  return (
    <KeyboardAvoidingView automaticOffset behavior="padding" collapsable={false} className={cn("bg-sheet-solid", !fits && "flex-1")}>
      <ScrollView keyboardShouldPersistTaps="handled" className="grow-0" style={{ maxHeight: height * 0.85 }}
        contentContainerClassName="gap-4 px-4 pb-8">
        {id.startsWith("question:") ? <TaskQuestion taskId={raw} />
          : id.startsWith("approval:") ? <Approval approvalId={raw} />
            : <Gone>There's nothing to answer here.</Gone>}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** The sheet's top: T3's sheet header, Close and what kind of thing it is, then what it is about in large type. */
function Header({ kicker, title }: { kicker: string; title: string }) {
  return (
    <>
      <View className="-mx-4"><SheetHeader title={kicker} onClose={() => router.back()} /></View>
      <Text accessibilityRole="header" className="-mt-2 font-t3-bold text-xl text-foreground">{title}</Text>
    </>
  );
}

function Gone({ children }: { children: ReactNode }) {
  return (
    <>
      <Header kicker="Board" title="Not waiting any more" />
      <Text className="text-base text-foreground-muted">{children}</Text>
    </>
  );
}

/** Before its read has come: the top line with Close at once, and a word when Perry can't be reached meanwhile. */
function Waiting({ kicker, title }: { kicker: string; title: string }) {
  const { connection } = usePerry();
  const away = connection.status !== "online" && connection.status !== "connecting";
  return (
    <>
      <Header kicker={kicker} title={title} />
      {away ? <Text className="text-base text-foreground-muted">Perry can't be reached right now. This shows once it's back.</Text> : null}
    </>
  );
}

/** A task's question as last seen waiting: kept while the answer goes, so the task moving on doesn't flash "already answered". */
type Shown = Pick<BoardThread, "id" | "title" | "question" | "updatedAt">;

/** A blocked task's question, as the Board asks it: Yes or No where it reads as one, Ask again once it expired, or your words. */
function TaskQuestion({ taskId }: { taskId: string }) {
  const { session } = usePerry();
  const args = { key: session!.server.key, id: `task:${taskId}` };
  const view = useQuery(api.board.thread, args);
  // An answer the Board asked ahead may be from before the task asked: only one read since says it isn't waiting.
  const asked = useIsCurrent(api.board.thread, args);
  const thread = view?.thread;
  const waiting = thread && thread.status === "waiting" && thread.question ? thread : null;
  const [shown, setShown] = useState<Shown | null>(null);
  // Answering: from the press until the sheet is gone.
  const [answering, setAnswering] = useState(false);
  if (waiting && !answering && (shown?.id !== waiting.id || shown.question !== waiting.question || shown.updatedAt !== waiting.updatedAt)) {
    setShown({ id: waiting.id, title: waiting.title, question: waiting.question, updatedAt: waiting.updatedAt });
  }
  const current = answering ? shown : waiting && shown;
  // Not come yet (the Board asks it ahead, so it seldom isn't): the sheet's top line, no spinner.
  if ((view === undefined || !asked) && !current) return <Waiting kicker="Question" title="A question from Perry" />;
  if (!current) return <Gone>That question has already been answered or is no longer waiting.</Gone>;
  const item: TaskQuestionItem = { kind: "question", id: taskId as Id<"tasks">, title: current.title, text: current.question!, at: current.updatedAt };
  return <TaskForm key={`${current.updatedAt}`} item={item} onAnswering={setAnswering} />;
}

/** Whether the sheet is still up: one closed while its answer was sending must not go back from the screen under it. */
function useShown() {
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);
  return shown;
}

function TaskForm({ item, onAnswering }: { item: TaskQuestionItem; onAnswering: (answering: boolean) => void }) {
  const { connection } = usePerry();
  const task = useTaskAnswer(item);
  const [choice, setChoice] = useState<string | null>(null);
  const [own, setOwn] = useState("");
  useUnsent(own);
  const offline = connection.status !== "online";
  const options = task.expired ? ["Ask again"] : task.need.yesNo ? ["Yes", "No"] : [];
  const answer = own.trim() || (choice ? TASK_REPLIES[choice] ?? choice : "");
  // From the press until the sheet has gone: "Sending…" never turns back into Continue while it closes.
  const [sending, setSending] = useState(false);
  const shown = useShown();
  const ready = Boolean(answer) && task.ready && !sending && !offline;
  const send = async () => {
    if (!ready) return;
    setSending(true);
    onAnswering(true);
    if (await task.send(answer)) {
      haptic.success();
      if (shown.current) router.back();
    } else {
      haptic.error();
      setSending(false);
      onAnswering(false);
    }
  };
  return (
    <View testID="ask-question" className="gap-4">
      <Header kicker="Question" title={task.title} />
      <Text selectable className="text-base text-foreground">{task.need.question}</Text>
      {task.need.details ? <Text selectable className="text-sm text-foreground-secondary">{task.need.details}</Text> : null}
      {options.length ? (
        // T3's single choice: rows of an inset list, the chosen one ticked.
        <View accessibilityRole="radiogroup">
          <ListSection>
            {options.map((label, i) => {
              const on = !own.trim() && choice === label;
              return (
                <View key={label}>
                  {i ? <View className="ml-4 h-px bg-border-subtle" /> : null}
                  <RowPressable accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={label}
                    onPress={() => { setOwn(""); setChoice(label); }}>
                    <ListRowLayout label={label} accessory={<RadioIndicator selected={on} />} />
                  </RowPressable>
                </View>
              );
            })}
          </ListSection>
        </View>
      ) : null}
      <View className="overflow-hidden border-continuous bg-grouped-card" style={{ borderRadius: MOBILE_SHAPE.group.ios }}>
        <AppTextInput accessibilityLabel={`Your answer to ${task.title}`} placeholder={options.length ? "Or say it in your words" : "Your answer"}
          value={own} onChangeText={(text) => { setChoice(null); setOwn(text); }} multiline maxLength={4000} editable={!sending}
          className="max-h-40 min-h-[52px] rounded-none border-0 bg-transparent px-4 py-3.5" />
      </View>
      {task.error ? <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{task.error}</Text> : null}
      {offline ? <Text className="text-sm text-foreground-muted">You can answer once Perry is connected.</Text> : null}
      <Action fullWidth tone="primary" label={sending ? "Sending…" : "Continue"} accessibilityLabel="Continue" disabled={!ready} loading={sending} onPress={() => void send()} />
    </View>
  );
}

const PENDING = functionName(api.approvals.pending);

/** An approval read whole: a change to Brain's lines, or a command with no chat to dock in. */
function Approval({ approvalId }: { approvalId: string }) {
  const { key } = usePerry().session!.server;
  const client = useConvex();
  const active = useQuery(api.approvals.active, { key, id: approvalId });
  // Until its own read comes, the list of what waits that the Board and Chats keep live holds it already.
  const approval = active !== undefined ? active : (client.snapshot(PENDING, { key }).value as PendingApproval[] | undefined)?.find((row) => row.id === approvalId);
  const recent = useQuery(api.approvals.recent, approval === null ? { key } : "skip");
  // Kept while an answer goes: Perry's list drops it before the sheet has closed.
  const [held, setHeld] = useState<PendingApproval | null>(null);
  if (held) return <ApprovalForm approval={held} onAnswering={(on) => setHeld(on ? held : null)} />;
  if (approval === undefined || (approval === null && recent === undefined)) return <Waiting kicker="Approval" title="Perry asks before going on" />;
  if (!approval) return <Gone>{describeSettled(recent?.find((row) => row.id === approvalId))}</Gone>;
  return <ApprovalForm approval={approval} onAnswering={(on) => setHeld(on ? approval : null)} />;
}

type Choice = "approve" | "decline" | "always";

function ApprovalForm({ approval, onAnswering }: { approval: PendingApproval; onAnswering: (answering: boolean) => void }) {
  const client = useConvex();
  const { session, connection } = usePerry();
  const { key } = session!.server;
  const { say } = usePush();
  const offline = connection.status !== "online";
  const [answering, setAnswering] = useState<Choice | null>(null);
  const shown = useShown();
  // What went wrong stays in the sheet, beside what it is about, not on the Board behind it.
  const [warning, setWarning] = useState("");
  const brain = approval.proposal ? { ...approval, proposal: approval.proposal } : null;
  const respond = async (choice: Choice) => {
    if (answering !== null || offline) return;
    setAnswering(choice);
    setWarning("");
    onAnswering(true);
    if (choice === "decline") haptic.light();
    const outcome = await decide(client, key, approval, choice);
    if (outcome.tone === "quiet" || outcome.about) {
      say(outcome);
      if (outcome.tone === "quiet" && choice !== "decline") haptic.success();
      if (shown.current) router.back();
    } else {
      haptic.error();
      setWarning(outcome.text);
      setAnswering(null);
      onAnswering(false);
    }
  };
  const off = answering !== null || offline;
  return (
    <View testID="ask-approval" className="gap-4">
      <Header kicker={brain ? "Change to Brain" : "Approval"} title={approvalWhat(approval)} />
      {brain ? <Proposal approval={brain} /> : <Text selectable className="font-mono text-sm text-foreground">{approval.title}</Text>}
      {brain ? null : <ApprovalDetails approval={approval} />}
      {warning ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">{warning}</Text> : null}
      {offline ? <Text className="text-sm text-foreground-muted">You can answer once Perry is connected.</Text> : null}
      <View className="flex-row gap-2">
        <View className="flex-1"><Action fullWidth label="Decline" disabled={off} loading={answering === "decline"} onPress={() => void respond("decline")} /></View>
        <View className="flex-1"><Action fullWidth tone="primary" label={yesLabel(approval)} disabled={off} loading={answering === "approve"} onPress={() => void respond("approve")} /></View>
      </View>
      {approval.alwaysAllow && !brain ? (
        <View className="gap-1.5">
          <Text className="text-xs text-warning-foreground">Always allow saves a rule for {approval.alwaysAllow}.</Text>
          <Action fullWidth label="Always allow this rule" disabled={off} loading={answering === "always"} onPress={() => void respond("always")} />
        </View>
      ) : null}
    </View>
  );
}
