/**
 * What a reply waits on, docked in its own chat above the composer, as T3 Code's thread screen docks a pending
 * approval and a pending question (src/t3: PendingApprovalCard, PendingUserInputCard). This is Perry's side of them:
 * which approvals and questions wait in this chat, and answering them through the same calls and logic as the Board
 * (~/needs-you: decide.ts for approvals, useQuestionAnswers for a reply's questions, useTaskAnswer for a task's).
 */
import { useEffect, useRef, useState } from "react";
import { Keyboard } from "react-native";
import { Easing, useDerivedValue, useSharedValue, withTiming } from "react-native-reanimated";
import { useConvex, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { PendingApproval } from "@/convex/approvals";
import { decide, describeSettled, type Outcome } from "~/needs-you/decide";
import { TASK_REPLIES, useQuestionAnswers, useTaskAnswer, type TaskQuestionItem } from "~/needs-you/questions";
import { usePerry } from "~/perry/provider";
import { haptic } from "~/ui/haptic";
import { useUnsent } from "~/perry/unsent";
import { PendingApprovalCard, type ApprovalDecision, type PendingApprovalCardProps } from "~/t3/features/threads/PendingApprovalCard";
import { PendingUserInputCard, type PendingUserInputCardProps, type PendingUserInputQuestion } from "~/t3/features/threads/PendingUserInputCard";
import { USER_INPUT_TOGGLE_DURATION_MS } from "~/t3/features/threads/pendingUserInputLayout";

/** A question this chat waits on: a reply's own, or the blocked task the chat belongs to. */
export type Asked = { kind: "reply"; id: string; request: Doc<"userQuestions"> } | { kind: "task"; id: string; item: TaskQuestionItem };

/** A timer is set no further ahead than this, and set again when it fires: setTimeout cannot wait for days. */
const LONGEST_WAIT = 60 * 60_000;

/**
 * This chat's approvals, oldest first, each gone once it is answered anywhere or runs out, and the oldest question it
 * waits on. `focus`: the approval or question a notification or link opened the chat for; when it no longer waits,
 * `settled` says what became of it (in the Board's words), unless it was answered here (`answeredHere`).
 */
export function useChatRequests({ id, key, task, focus, answeredHere }: {
  id: Id<"conversations"> | undefined;
  key: string;
  /** The chat is a task's: its question is asked on the Board. */
  task: boolean;
  focus: { approval?: string; question?: string };
  /** Approvals and questions answered on this screen: their answer is not news. */
  answeredHere: ReadonlySet<string>;
}) {
  const all = useQuery(api.approvals.pending, id ? { key } : "skip");
  const replies = useQuery(api.questions.pending, id ? { key, conversationId: id } : "skip");
  const board = useQuery(api.board.get, id && task ? { key } : "skip");
  // The one opened is read by itself too: the list holds only the newest twenty (approvals.pending).
  const focused = useQuery(api.approvals.active, id && focus.approval ? { key, id: focus.approval } : "skip");
  const recent = useQuery(api.approvals.recent, focused === null ? { key } : "skip");

  // Gone when it runs out, as on the dashboard: the next deadline redraws this.
  const [, redraw] = useState(0);
  const now = Date.now();
  const listed = (all ?? []).filter((approval) => approval.chat?.id === id);
  if (focused && focused.chat?.id === id && !listed.some((approval) => approval.id === focused.id)) listed.push(focused);
  const approvals = listed.filter((approval) => approval.expiresAt > now).sort((a, b) => a.createdAt - b.createdAt);
  const next = Math.min(...listed.map((approval) => approval.expiresAt).filter((at) => at > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => redraw((count) => count + 1), Math.min(next - Date.now(), LONGEST_WAIT) + 50);
    return () => clearTimeout(timer);
  }, [next]);

  const oldest = [...(replies ?? [])].sort((a, b) => a.createdAt - b.createdAt)[0];
  const thread = board?.threads.find((item) => item.kind === "task" && item.chatId === id);
  const waiting = thread ? board?.waiting.find((item) => item.kind === "question" && item.thread === thread.id) : undefined;
  const asked: Asked | null = oldest ? { kind: "reply", id: oldest._id, request: oldest }
    : thread && waiting ? { kind: "task", id: thread.id, item: { kind: "question", id: thread.id.slice("task:".length) as Id<"tasks">, title: thread.title, text: waiting.text, at: waiting.at } }
      : null;

  const settled = focus.approval && !answeredHere.has(focus.approval) && focused === null && recent ? describeSettled(recent.find((row) => row.id === focus.approval))
    : focus.question && !answeredHere.has(focus.question) && replies && !replies.some((row) => row._id === focus.question) ? "That question has already been answered or is no longer waiting."
      : null;
  return { approvals, asked, settled };
}

const USER_INPUT_TOGGLE_TIMING = { duration: USER_INPUT_TOGGLE_DURATION_MS, easing: Easing.out(Easing.cubic) };

/**
 * The question card's collapse, as T3's thread screen keeps it: a toggle applies only to the question it was made on,
 * a new question opens expanded at once, and the card and the list's room for it move together.
 */
export function useUserInputMotion(requestId: string | null) {
  const [toggle, setToggle] = useState<{ requestId: string; collapsed: boolean } | null>(null);
  const toggled = toggle !== null && toggle.requestId === requestId;
  const collapsed = toggled && toggle.collapsed;
  const motion = !toggled ? "fresh" : collapsed ? "collapsed" : "expanded";
  const cardProgress = useDerivedValue<number>(() => motion === "fresh" ? 1 : withTiming(motion === "collapsed" ? 0 : 1, USER_INPUT_TOGGLE_TIMING), [motion]);
  // Collapsing the inset is instant: the sinking card still covers the strip being revealed (T3).
  const insetProgress = useDerivedValue<number>(() => motion === "collapsed" ? 0 : motion === "fresh" ? 1 : withTiming(1, USER_INPUT_TOGGLE_TIMING), [motion]);
  const cardCoverage = useSharedValue(0);
  const onToggle = () => {
    if (requestId === null) return;
    if (!collapsed) Keyboard.dismiss();
    setToggle({ requestId, collapsed: !collapsed });
  };
  return { collapsed, onToggle, cardProgress, insetProgress, cardCoverage };
}

/** The oldest of this chat's approvals, answered with decide.ts: a late or failed answer comes back as an outcome. */
export function ApprovalDock({ approvals, offline, maxHeight, onAnswering, onOutcome }: {
  approvals: PendingApproval[];
  offline: boolean;
  /** The room for the card (its details scroll inside it). */
  maxHeight?: PendingApprovalCardProps["maxHeight"];
  onAnswering: (id: string) => void;
  onOutcome: (outcome: Outcome) => void;
}) {
  const client = useConvex();
  const { key } = usePerry().session!.server;
  const [responding, setResponding] = useState<string | null>(null);
  const approval = approvals[0]!;
  const respond = async (requestId: string, decision: ApprovalDecision) => {
    if (responding !== null || offline || requestId !== approval.id) return;
    setResponding(requestId);
    onAnswering(requestId);
    if (decision === "decline") haptic.light();
    onOutcome({ tone: "quiet", text: "Sending your answer…", pending: true });
    const outcome = await decide(client, key, approval, decision);
    // An answer that went through keeps the buttons off until the card goes; any other can be tried again.
    if (outcome.tone !== "quiet") setResponding((current) => current === requestId ? null : current);
    // An answer that came too late (settled elsewhere) is news, not a failure.
    if (outcome.tone === "warning") { if (!outcome.about) haptic.error(); }
    else if (decision !== "decline") haptic.success();
    onOutcome(outcome);
  };
  return <PendingApprovalCard canOperateThread={!offline} approval={approval} count={approvals.length} respondingApprovalId={responding} onRespond={respond} {...(maxHeight ? { maxHeight } : {})} />;
}

type Layout = Pick<PendingUserInputCardProps, "canOperateThread" | "maxHeight" | "collapsed" | "onToggleCollapsed" | "onStopThread" | "cardProgress" | "cardCoverage" | "onLayout" | "onInputFocusChange">;

/** The question this chat waits on, in T3's card. `onAnswering`: it is being answered here; `onAnswered`: Perry has the answer. */
export function QuestionDock({ asked, layout, onAnswering, onAnswered }: { asked: Asked; layout: Layout; onAnswering: (id: string) => void; onAnswered: () => void }) {
  return asked.kind === "reply"
    ? <ReplyQuestion key={asked.id} request={asked.request} layout={layout} onAnswering={onAnswering} onAnswered={onAnswered} />
    : <TaskQuestion key={asked.id} item={asked.item} layout={layout} onAnswered={onAnswered} />;
}

function ReplyQuestion({ request, layout, onAnswering, onAnswered }: { request: Doc<"userQuestions">; layout: Layout; onAnswering: (id: string) => void; onAnswered: () => void }) {
  const form = useQuestionAnswers(request);
  useUnsent(request.questions.map(form.textFor).join(""));
  const questions = request.questions.map((question): PendingUserInputQuestion & { source: typeof question } => ({
    id: question.id, header: question.header, question: question.question, options: question.options, multiSelect: question.multiple === true, source: question,
  }));
  const source = (question: PendingUserInputQuestion) => questions.find((item) => item.id === question.id)!.source;
  return (
    <PendingUserInputCard {...layout} pendingUserInput={{ requestId: request._id, questions }}
      isOptionSelected={(question, value) => form.isSelected(source(question), value)}
      customAnswer={(question) => form.textFor(source(question))}
      onSelectOption={(question, value) => form.choose(source(question), value)}
      onChangeCustomAnswer={(question, value) => form.write(source(question), value)}
      answered={!form.unanswered} responding={form.busy} error={form.error || null}
      onSubmit={async () => { onAnswering(request._id); if (await form.send()) { haptic.success(); onAnswered(); } else haptic.error(); }} />
  );
}

/** A task's question as the Board asks it: Yes or No where it reads as one, Ask again once it expired, or your words. */
function TaskQuestion({ item, layout, onAnswered }: { item: TaskQuestionItem; layout: Layout; onAnswered: () => void }) {
  const task = useTaskAnswer(item);
  const [choice, setChoice] = useState<string | null>(null);
  const [own, setOwn] = useState("");
  useUnsent(own);
  const sending = useRef(false);
  const options = task.expired ? [{ label: "Ask again" }] : task.need.yesNo ? [{ label: "Yes" }, { label: "No" }] : [];
  const question: PendingUserInputQuestion = { id: "answer", header: task.title, question: task.need.question, ...(task.need.details ? { details: task.need.details } : {}), options };
  const answer = own.trim() || (choice ? TASK_REPLIES[choice] ?? choice : "");
  return (
    <PendingUserInputCard {...layout} pendingUserInput={{ requestId: `task:${item.id}`, questions: [question] }}
      isOptionSelected={(_question, value) => !own.trim() && choice === value}
      customAnswer={() => own}
      onSelectOption={(_question, value) => { setOwn(""); setChoice(value); }}
      onChangeCustomAnswer={(_question, value) => { setChoice(null); setOwn(value); }}
      answered={Boolean(answer) && task.ready} responding={task.busy} error={task.error || null}
      onSubmit={async () => {
        if (sending.current) return;
        sending.current = true;
        try { if (await task.send(answer)) { haptic.success(); onAnswered(); } else haptic.error(); } finally { sending.current = false; }
      }} />
  );
}
