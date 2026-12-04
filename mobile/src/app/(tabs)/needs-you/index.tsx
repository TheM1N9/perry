/**
 * What waits for the owner: approvals, questions and the to-do list. A
 * notification or perry:// link opens it with the item named in the address
 * (src/push/payload.ts), which is shown first.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { askOf } from "@/convex/lib/plain";
import { ApprovalCard, FocusedApproval } from "~/needs-you/approvals";
import { Section } from "~/needs-you/parts";
import { ChatQuestions, FocusedQuestion, TaskQuestion, type TaskQuestionItem } from "~/needs-you/questions";
import { Todos } from "~/needs-you/todos";
import { usePerry } from "~/perry/provider";
import { PushCard } from "~/push/cards";
import { usePush } from "~/push/push";
import { Button, Empty, Loading, Notice, Screen } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function NeedsYou() {
  const { key } = usePerry().session!.server;
  const { outcome, say } = usePush();
  const focus = useLocalSearchParams<{ approval?: string; question?: string; chat?: string; todo?: string }>();
  const approvals = useQuery(api.approvals.pending, { key });
  const questionCount = useQuery(api.questions.pendingCount, { key });
  const inbox = useQuery(api.dashboard.getInbox, { key });
  // The Board names the chats that wait on a question; asked for only while one does.
  const board = useQuery(api.board.get, questionCount ? { key } : "skip");

  const tasks = inbox?.filter((item): item is TaskQuestionItem => item.kind === "question").sort((a, b) => b.at - a.at);
  // The same question asked twice (a request whose approval expired again) is listed once, the newest; a notification
  // still opens whichever one it names, from the full list.
  const listed = tasks?.filter((item, index, all) => all.findIndex((other) => other.title === item.title && askOf(other.text).question === askOf(item.text).question) === index);
  const chats = new Map<string, string | undefined>();
  for (const item of board?.waiting ?? []) {
    const chat = item.id.startsWith("native-question:") ? /^\/chat\/([\w-]+)/.exec(item.href)?.[1] : undefined;
    if (chat) chats.set(chat, item.where);
  }
  const loading = approvals === undefined || questionCount === undefined || tasks === undefined || (questionCount > 0 && board === undefined);
  const focused = focus.approval || focus.question;
  const showFocus = focused && outcome?.about !== focused;
  const others = approvals?.filter((approval) => approval.id !== focus.approval) ?? [];
  const otherTasks = listed?.filter((item) => item.id !== focus.question) ?? [];
  const nothing = !loading && !showFocus && !approvals.length && !questionCount && !tasks.length;
  const close = () => { say(null); router.setParams({ approval: undefined, question: undefined, chat: undefined, todo: undefined }); };

  return (
    <Screen>
      <PushCard />
      {outcome ? <Notice tone={outcome.tone} message={outcome.text}><Button variant="secondary" label="OK" onPress={close} /></Notice> : null}
      {showFocus ? (
        <Section title="Opened">
          {focus.approval ? <FocusedApproval id={focus.approval} /> : <FocusedQuestion id={focus.question!} conversationId={focus.chat || undefined} tasks={tasks} />}
          <Button variant="secondary" label="Close" onPress={close} />
        </Section>
      ) : null}
      {loading ? <Loading label="Checking what needs you" /> : nothing ? <Empty title="You’re all caught up" message="Approvals and questions from Perry show up here." /> : (
        <>
          {others.length > 0 ? <Section title="Approvals">{others.map((approval) => <ApprovalCard key={approval.id} approval={approval} />)}</Section> : null}
          {chats.size > 0 || otherTasks.length > 0 ? (
            <Section title="Questions">
              {[...chats].map(([id, title]) => <ChatQuestions key={id} conversationId={id} title={title} skip={focus.question} />)}
              {otherTasks.map((item) => <TaskQuestion key={item.id} item={item} />)}
            </Section>
          ) : null}
        </>
      )}
      <Todos focused={focus.todo || undefined} />
    </Screen>
  );
}
