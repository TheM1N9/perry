/**
 * Answering the questions that wait for the owner: the ones a reply stops on (as
 * components/dashboard/chat/questions.tsx) and a blocked task's (as the Board's answer box). A chat's docked card
 * (~/chats/dock.tsx) and the Board's sheet (app/(paired)/ask/[id].tsx) both answer through these.
 */
import { useState } from "react";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { InboxItem } from "@/convex/dashboard";
import { ASK_AGAIN, askOf, isYesNo } from "@/convex/lib/plain";
import { errorText } from "@/lib/format";
import { usePerry } from "~/perry/provider";

export type TaskQuestionItem = Extract<InboxItem, { kind: "question" }>;

type Question = Doc<"userQuestions">["questions"][number];

/**
 * A reply's questions being answered, as the dashboard's form reads them: a choice, or words of your own instead,
 * for each. The chat's docked card (~/chats/dock.tsx) answers through it.
 */
export function useQuestionAnswers(request: Doc<"userQuestions">) {
  const { key } = usePerry().session!.server;
  const submit = useMutation(api.questions.answer);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = Object.assign(Object.create(null) as Record<string, string[]>, request.answers, answers);
  const textFor = (question: Question) => Object.hasOwn(other, question.id) ? other[question.id]! : selected[question.id]?.some((value) => !question.options.some((option) => option.label === value)) ? selected[question.id]!.join(", ") : "";
  const unanswered = request.questions.some((question) => !textFor(question).trim() && !selected[question.id]?.length);
  const isSelected = (question: Question, label: string) => selected[question.id]?.includes(label) ?? false;
  const choose = (question: Question, label: string) => {
    setOther((current) => ({ ...current, [question.id]: "" }));
    setAnswers((current) => {
      const saved = Object.hasOwn(current, question.id) ? current[question.id]! : selected[question.id] ?? [];
      const before = saved.filter((value) => question.options.some((known) => known.label === value));
      return { ...current, [question.id]: question.multiple ? before.includes(label) ? before.filter((value) => value !== label) : [...before, label] : [label] };
    });
  };
  const write = (question: Question, value: string) => {
    setAnswers((current) => ({ ...current, [question.id]: [] }));
    setOther((current) => ({ ...current, [question.id]: value }));
  };
  /** Sends the answers; true once Perry has them. A failure is kept in `error`. */
  const send = async () => {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      await submit({ key, id: request._id, answers: Object.fromEntries(request.questions.map((question) => [question.id, textFor(question).trim() ? [textFor(question).trim()] : selected[question.id] ?? []])) });
      return true;
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
      return false;
    }
  };
  return { textFor, unanswered, isSelected, choose, write, send, busy, error };
}

/**
 * A blocked task's question being answered, as the Board asks it: the question in a sentence, its details, and the
 * answer sent with the version of the question it answers (tasks.resume). The Board's sheet and the task's chat share it.
 */
export function useTaskAnswer(item: TaskQuestionItem) {
  const { key } = usePerry().session!.server;
  const thread = useQuery(api.board.thread, { key, id: `task:${item.id}` });
  const answerTask = useMutation(api.tasks.answerFromDashboard);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const need = thread?.thread.need ?? { ...askOf(item.text), yesNo: isYesNo(askOf(item.text).question) };
  const expired = "expired" in need && need.expired === true;
  /** Sends the answer; true once Perry has it. A failure is kept in `error`. */
  const send = async (text: string) => {
    if (busy || !text || thread === undefined) return false;
    setBusy(true);
    setError("");
    try {
      await answerTask({ key, id: item.id as Id<"tasks">, answer: text, decisionVersion: thread?.task?.decision?.version });
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { thread, need, expired, title: thread?.thread.title ?? item.title, chatId: thread?.thread.chatId, ready: thread !== undefined, send, busy, error };
}

/** What Yes, No and Ask again send for a task. */
export const TASK_REPLIES: Record<string, string> = { Yes: "Yes.", No: "No.", "Ask again": ASK_AGAIN };
