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
import { Card } from "./parts";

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

function QuestionForm({ request, title, focused }: { request: Doc<"userQuestions">; title?: string; focused?: boolean }) {
  const { key } = usePerry().session!.server;
  const submit = useMutation(api.questions.answer);
  const { say } = usePush();
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = Object.assign(Object.create(null) as Record<string, string[]>, request.answers, answers);
  const textFor = (question: Doc<"userQuestions">["questions"][number]) => Object.hasOwn(other, question.id) ? other[question.id]! : selected[question.id]?.some((value) => !question.options.some((option) => option.label === value)) ? selected[question.id]!.join(", ") : "";
  const unanswered = request.questions.some((question) => !textFor(question).trim() && !selected[question.id]?.length);

  const send = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await submit({ key, id: request._id, answers: Object.fromEntries(request.questions.map((question) => [question.id, textFor(question).trim() ? [textFor(question).trim()] : selected[question.id] ?? []])) });
      say({ tone: "quiet", text: "Answered. I’ll continue the same work.", about: request._id });
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  return (
    <Card focused={focused}>
      {title ? <Text variant="muted">in {title}</Text> : null}
      {request.questions.map((question) => (
        <View key={question.id} style={styles.question}>
          {question.header ? <Text variant="heading">{question.header}</Text> : null}
          <Text selectable>{question.question}</Text>
          {question.options.map((option) => (
            <Option key={option.label} label={option.label} description={option.description} multiple={question.multiple === true} disabled={busy}
              selected={selected[question.id]?.includes(option.label) ?? false}
              onPress={() => {
                setOther((current) => ({ ...current, [question.id]: "" }));
                setAnswers((current) => {
                  const saved = Object.hasOwn(current, question.id) ? current[question.id]! : selected[question.id] ?? [];
                  const before = saved.filter((value) => question.options.some((known) => known.label === value));
                  return { ...current, [question.id]: question.multiple ? before.includes(option.label) ? before.filter((label) => label !== option.label) : [...before, option.label] : [option.label] };
                });
              }} />
          ))}
          <Field label={`Your answer${question.options.length ? " (or choose above)" : ""}`} multiline maxLength={4000} editable={!busy} autoCapitalize="sentences" autoCorrect value={textFor(question)}
            onChangeText={(value) => {
              setAnswers((current) => ({ ...current, [question.id]: [] }));
              setOther((current) => ({ ...current, [question.id]: value }));
            }} />
        </View>
      ))}
      {error ? <Text variant="error" accessibilityRole="alert">{error}</Text> : null}
      <Button label={busy ? "Sending…" : "Continue"} busy={busy} disabled={unanswered} onPress={() => void send()} />
    </Card>
  );
}

/** The questions one chat is waiting on, but the focused one, shown above. */
export function ChatQuestions({ conversationId, title, skip }: { conversationId: string; title?: string; skip?: string }) {
  const { key } = usePerry().session!.server;
  const requests = useQuery(api.questions.pending, { key, conversationId });
  return <>{requests?.filter((request) => request._id !== skip).map((request) => <QuestionForm key={request._id} request={request} title={title} />)}</>;
}

export function TaskQuestion({ item, focused }: { item: TaskQuestionItem; focused?: boolean }) {
  const { key } = usePerry().session!.server;
  const { say } = usePush();
  // The answer names the version of the question it answers (tasks.resume).
  const thread = useQuery(api.board.thread, { key, id: `task:${item.id}` });
  const answerTask = useMutation(api.tasks.answerFromDashboard);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [details, setDetails] = useState(false);
  // The question in a sentence, as the Board asks it; what the agent wrote in full stays behind Show details.
  const need = thread?.thread.need ?? { ...askOf(item.text), yesNo: isYesNo(askOf(item.text).question) };
  const now = useNow(60_000);
  const days = Math.floor((now - item.at) / 86_400_000);
  const send = async (text = answer.trim()) => {
    if (busy || !text) return;
    setBusy(true);
    setError("");
    try {
      await answerTask({ key, id: item.id as Id<"tasks">, answer: text, decisionVersion: thread?.task?.decision?.version });
      setAnswer("");
      say({ tone: "quiet", text: "Answered. It carries on.", about: item.id });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card focused={focused}>
      <View>
        <Text variant="muted">{days >= 1 ? `Waiting ${days} ${days === 1 ? "day" : "days"}` : "A task needs your answer"}</Text>
        <Text variant="heading">{thread?.thread.title ?? item.title}</Text>
      </View>
      <Text selectable>{need.question}</Text>
      {need.details ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: details }} onPress={() => setDetails(!details)} style={styles.details}>
          <Text variant="muted">{details ? "Hide details" : "Show details"}</Text>
        </Pressable>
      ) : null}
      {details && need.details ? <Text variant="muted" selectable>{need.details}</Text> : null}
      {"expired" in need && need.expired ? (
        <View style={styles.choices}>
          <Button label="Ask again" busy={busy} disabled={thread === undefined} onPress={() => void send(ASK_AGAIN)} />
        </View>
      ) : need.yesNo ? (
        <View style={styles.choices}>
          <Button label="Yes" busy={busy} disabled={thread === undefined} onPress={() => void send("Yes.")} />
          <Button label="No" variant="secondary" busy={busy} disabled={thread === undefined} onPress={() => void send("No.")} />
        </View>
      ) : null}
      <Field label={need.yesNo ? "Or reply in your own words" : `Answer for ${thread?.thread.title ?? item.title}`} multiline maxLength={4000} editable={!busy} autoCapitalize="sentences" autoCorrect value={answer} onChangeText={setAnswer} />
      {error ? <Text variant="error" accessibilityRole="alert">{error}</Text> : null}
      <Button label={busy ? "Sending…" : "Answer"} busy={busy} disabled={!answer.trim() || thread === undefined} onPress={() => void send()} />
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
