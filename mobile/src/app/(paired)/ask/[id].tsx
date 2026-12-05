/**
 * What the Board asks in a sheet over itself: a blocked task's question (`question:<task id>`), in T3's question
 * card as its chat docks it (~/chats/dock.tsx), and a change to Brain or an approval with no chat
 * (`approval:<id>`), in T3's approval card, read whole before it is answered. Answered, the sheet closes; one that no
 * longer waits says what became of it.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useDerivedValue, useSharedValue, type DerivedValue } from "react-native-reanimated";
import { useConvex, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { PendingApproval } from "@/convex/approvals";
import { haptic } from "~/board/motion";
import { QuestionDock, type Asked } from "~/chats/dock";
import { decide, describeSettled } from "~/needs-you/decide";
import { usePerry } from "~/perry/provider";
import { usePush } from "~/push/push";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { PendingApprovalCard, type ApprovalDecision } from "~/t3/features/threads/PendingApprovalCard";
import { useColors } from "~/theme";
import { Loading } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

/** Room kept around the card inside the sheet. */
const GUTTER = 12;

export default function AskSheet() {
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const colors = useColors();
  const raw = id.slice(id.indexOf(":") + 1);
  // The card's room: what the sheet gives, less the bar and gutters. The details or answers scroll inside it.
  const room = useSharedValue(0);
  const maxHeight = useDerivedValue(() => room.value);
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View className="flex-row items-center justify-end px-3 pt-2">
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => router.back()} hitSlop={8} className="min-h-[44px] justify-center px-2 active:opacity-60">
          <Text className="font-t3-medium text-base text-primary-text">Close</Text>
        </Pressable>
      </View>
      <View className="flex-1 justify-end" style={{ padding: GUTTER }} onLayout={(event) => room.set(Math.max(0, event.nativeEvent.layout.height - GUTTER * 2))}>
        {id.startsWith("question:") ? <TaskQuestion taskId={raw} maxHeight={maxHeight} />
          : id.startsWith("approval:") ? <Approval approvalId={raw} maxHeight={maxHeight} />
            : <Gone>There's nothing to answer here.</Gone>}
      </View>
    </View>
  );
}

function Gone({ children }: { children: ReactNode }) {
  return <View className="flex-1 items-center justify-center px-6"><Text className="text-center text-base text-foreground-muted">{children}</Text></View>;
}

type Room = DerivedValue<number>;

/** A blocked task's question, as the Board asks it: Yes or No where it reads as one, Ask again once it expired, or your words. */
function TaskQuestion({ taskId, maxHeight }: { taskId: string; maxHeight: Room }) {
  const { session, connection } = usePerry();
  const view = useQuery(api.board.thread, { key: session!.server.key, id: `task:${taskId}` });
  const cardProgress = useSharedValue(1);
  const cardCoverage = useSharedValue(0);
  // Once Perry has the answer the sheet closes; the task moving on meanwhile is not news.
  const [answered, setAnswered] = useState(false);
  if (answered) return null;
  if (view === undefined) return <Loading label="Opening the question" />;
  const thread = view?.thread;
  if (!thread || thread.status !== "waiting" || !thread.question) return <Gone>That question has already been answered or is no longer waiting.</Gone>;
  const asked: Asked = { kind: "task", id: thread.id, item: { kind: "question", id: taskId as Id<"tasks">, title: thread.title, text: thread.question, at: thread.updatedAt } };
  return (
    <QuestionDock asked={asked} onAnswering={() => {}}
      onAnswered={() => { setAnswered(true); haptic.success(); router.back(); }}
      layout={{ canOperateThread: connection.status === "online", maxHeight, collapsed: false, onToggleCollapsed: () => router.back(), cardProgress, cardCoverage }} />
  );
}

/** An approval read whole: a change to Brain's lines, or a command with no chat to dock in. */
function Approval({ approvalId, maxHeight }: { approvalId: string; maxHeight: Room }) {
  const { session, connection } = usePerry();
  const { key } = session!.server;
  const approval = useQuery(api.approvals.active, { key, id: approvalId });
  const recent = useQuery(api.approvals.recent, approval === null ? { key } : "skip");
  if (approval === undefined || (approval === null && recent === undefined)) return <Loading label="Opening the approval" />;
  if (!approval) return <Gone>{describeSettled(recent?.find((row) => row.id === approvalId))}</Gone>;
  return <ApprovalCard approval={approval} offline={connection.status !== "online"} maxHeight={maxHeight} />;
}

function ApprovalCard({ approval, offline, maxHeight }: { approval: PendingApproval; offline: boolean; maxHeight: Room }) {
  const client = useConvex();
  const { key } = usePerry().session!.server;
  const { say } = usePush();
  const [responding, setResponding] = useState<string | null>(null);
  // What went wrong stays in the sheet, over the card it is about, not on the Board behind it.
  const [warning, setWarning] = useState("");
  const respond = async (requestId: string, decision: ApprovalDecision) => {
    if (responding !== null || offline) return;
    setResponding(requestId);
    setWarning("");
    if (decision === "decline") haptic.light();
    const outcome = await decide(client, key, approval, decision);
    if (outcome.tone === "quiet" || outcome.about) {
      say(outcome);
      if (outcome.tone === "quiet" && decision !== "decline") haptic.success();
      router.back();
    } else {
      setWarning(outcome.text);
      setResponding(null);
    }
  };
  return (
    <View className="gap-2">
      {warning ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" className="px-2 text-sm text-danger-foreground">{warning}</Text> : null}
      <PendingApprovalCard canOperateThread={!offline} approval={approval} count={1} respondingApprovalId={responding} onRespond={respond} maxHeight={maxHeight} />
    </View>
  );
}
