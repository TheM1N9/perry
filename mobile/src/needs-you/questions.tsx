/**
 * Questions waiting for the owner, answered here: the ones a reply stops on
 * (as components/dashboard/chat/questions.tsx) and a blocked task's (as the
 * Board's answer box).
 */
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import type { InboxItem } from "@/convex/dashboard";
import { ASK_AGAIN, askOf, isYesNo } from "@/convex/lib/plain";
import { errorText } from "@/lib/format";
import { usePerry } from "~/perry/provider";
import { usePush } from "~/push/push";
import { useNow } from "./todos";
import { font, radius, size, space, TARGET, useColors } from "~/theme";
import { Button, Field, Loading, Text } from "~/ui";
import { Card, OpenChat } from "./parts";

export type TaskQuestionItem = Extract<InboxItem, { kind: "question" }>;

function Option({ label, description, selected, multiple, disabled, onPress }: { label: string; description: string; selected: boolean; multiple: boolean; disabled: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole={multiple ? "checkbox" : "radio"} accessibilityState={{ checked: selected, disabled }} disabled={disabled} onPress={onPress}
      style={[styles.option, { borderColor: selected ? colors.primary : colors.input, backgroundColor: selected ? colors.brandSoft : colors.card }]}>
      <Text style={[font("medium"), { fontSize: size.md }]}>{label}</Text>
      {description ? <Text variant="muted">{description}</Text> : null}
    </Pressable>
  );
}

type Question = Doc<"userQuestions">["questions"][number];

/**
 * A reply's questions being answered, as the dashboard's form reads them: a choice, or words of your own instead,
 * for each. Needs you's card and the chat's docked one (~/chats/dock.tsx) both answer through it.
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

function QuestionForm({ request, title, focused }: { request: Doc<"userQuestions">; title?: string; focused?: boolean }) {
  const { say } = usePush();
  const form = useQuestionAnswers(request);
  const { busy, error } = form;

  const send = async () => {
    if (await form.send()) say({ tone: "quiet", text: "Answered. I’ll continue the same work.", about: request._id });
  };

  return (
    <Card focused={focused}>
      {title ? <Text variant="muted">in {title}</Text> : null}
      <OpenChat id={request.conversationId} />
      {request.questions.map((question) => (
        <View key={question.id} style={styles.question}>
          {question.header ? <Text variant="heading">{question.header}</Text> : null}
          <Text selectable>{question.question}</Text>
          {question.options.map((option) => (
            <Option key={option.label} label={option.label} description={option.description} multiple={question.multiple === true} disabled={busy}
              selected={form.isSelected(question, option.label)} onPress={() => form.choose(question, option.label)} />
          ))}
          <Field label={`Your answer${question.options.length ? " (or choose above)" : ""}`} multiline maxLength={4000} editable={!busy} autoCapitalize="sentences" autoCorrect value={form.textFor(question)}
            onChangeText={(value) => form.write(question, value)} />
        </View>
      ))}
      {error ? <Text variant="error" accessibilityRole="alert">{error}</Text> : null}
      <Button label={busy ? "Sending…" : "Continue"} busy={busy} disabled={form.unanswered} onPress={() => void send()} />
    </Card>
  );
}

/** The questions one chat is waiting on, but the focused one, shown above. */
export function ChatQuestions({ conversationId, title, skip }: { conversationId: string; title?: string; skip?: string }) {
  const { key } = usePerry().session!.server;
  const requests = useQuery(api.questions.pending, { key, conversationId });
  return <>{requests?.filter((request) => request._id !== skip).map((request) => <QuestionForm key={request._id} request={request} title={title} />)}</>;
}

/**
 * A blocked task's question being answered, as the Board asks it: the question in a sentence, its details, and the
 * answer sent with the version of the question it answers (tasks.resume). Needs you and the task's chat share it.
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

export function TaskQuestion({ item, focused }: { item: TaskQuestionItem; focused?: boolean }) {
  const { say } = usePush();
  const task = useTaskAnswer(item);
  const { need, busy, error } = task;
  const [answer, setAnswer] = useState("");
  const [details, setDetails] = useState(false);
  const now = useNow(60_000);
  const days = Math.floor((now - item.at) / 86_400_000);
  const send = async (text = answer.trim()) => {
    if (await task.send(text)) {
      setAnswer("");
      say({ tone: "quiet", text: "Answered. It carries on.", about: item.id });
    }
  };
  return (
    <Card focused={focused}>
      <View>
        <Text variant="muted">{days >= 1 ? `Waiting ${days} ${days === 1 ? "day" : "days"}` : "A task needs your answer"}</Text>
        <Text variant="heading">{task.title}</Text>
      </View>
      {task.chatId ? <OpenChat id={task.chatId} /> : null}
      <Text selectable>{need.question}</Text>
      {need.details ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: details }} onPress={() => setDetails(!details)} style={styles.details}>
          <Text variant="muted">{details ? "Hide details" : "Show details"}</Text>
        </Pressable>
      ) : null}
      {details && need.details ? <Text variant="muted" selectable>{need.details}</Text> : null}
      {task.expired ? (
        <View style={styles.choices}>
          <Button label="Ask again" busy={busy} disabled={!task.ready} onPress={() => void send(TASK_REPLIES["Ask again"])} />
        </View>
      ) : need.yesNo ? (
        <View style={styles.choices}>
          <Button label="Yes" busy={busy} disabled={!task.ready} onPress={() => void send(TASK_REPLIES.Yes)} />
          <Button label="No" variant="secondary" busy={busy} disabled={!task.ready} onPress={() => void send(TASK_REPLIES.No)} />
        </View>
      ) : null}
      <Field label={need.yesNo ? "Or reply in your own words" : `Answer for ${task.title}`} multiline maxLength={4000} editable={!busy} autoCapitalize="sentences" autoCorrect value={answer} onChangeText={setAnswer} />
      {error ? <Text variant="error" accessibilityRole="alert">{error}</Text> : null}
      <Button label={busy ? "Sending…" : "Answer"} busy={busy} disabled={!answer.trim() || !task.ready} onPress={() => void send()} />
    </Card>
  );
}

/** The question a notification or link opened: to answer, or that it no longer waits. */
export function FocusedQuestion({ id, conversationId, tasks }: { id: string; conversationId?: string; tasks: TaskQuestionItem[] | undefined }) {
  const { key } = usePerry().session!.server;
  const requests = useQuery(api.questions.pending, conversationId ? { key, conversationId } : "skip");
  const request = requests?.find((row) => row._id === id);
  const task = tasks?.find((item) => item.id === id);
  if (request) return <QuestionForm request={request} focused />;
  if (task) return <TaskQuestion item={task} focused />;
  if (tasks === undefined || (conversationId && requests === undefined)) return <Loading label="Opening the question" />;
  return <Card focused><Text>That question has already been answered or is no longer waiting.</Text></Card>;
}

const styles = StyleSheet.create({
  question: { gap: space[2] },
  details: { minHeight: TARGET, justifyContent: "center" },
  choices: { flexDirection: "row", gap: space[2] },
  option: { minHeight: TARGET, justifyContent: "center", borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: space[3], paddingVertical: space[2] },
});
