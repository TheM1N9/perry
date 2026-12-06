/**
 * perry://approval/&lt;id&gt; (E52): the approval's chat, where it waits above the composer, or the Board, opened on
 * that approval, when it has no chat or is not found. Without a pairing the pairing screen shows instead (the
 * screens behind it are guarded, app/_layout.tsx).
 *
 * The Board is reached by going back to the tabs under this (router.dismissTo), not by replacing it: opened cold the
 * stack is already the tabs and this, and a replace would add a second set of tabs, kept mounted out of sight. A
 * chat opens over the tabs, so it takes this one's place.
 */
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";
import { functionName } from "@/client/backend";
import { useConvex, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { PendingApproval } from "@/convex/approvals";
import { usePerry } from "~/perry/provider";
import { useColors } from "~/theme";

const PENDING = functionName(api.approvals.pending);

export { ScreenError as ErrorBoundary } from "~/ui";

export default function ApprovalLink() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session, connection } = usePerry();
  // Still connecting (a cold start from a notification) or Perry restarting: wait for the answer. Offline, the Board
  // says why and shows the approval once Perry answers; a spinner here would wait without a word.
  const unreachable = connection.status === "offline" || connection.status === "unauthorized" || connection.status === "outdated";
  const client = useConvex();
  const colors = useColors();
  const key = session!.server.key;
  const active = useQuery(api.approvals.active, unreachable ? "skip" : { key, id });
  // What waits, as Chats and the Board keep it live: its chat is known at once when the app was open.
  const approval = active !== undefined ? active : (unreachable ? undefined : (client.snapshot(PENDING, { key }).value as PendingApproval[] | undefined)?.find((row) => row.id === id));
  const toBoard = unreachable || approval === null || (approval !== undefined && !approval.chat);
  useEffect(() => {
    if (toBoard) router.dismissTo({ pathname: "/board", params: { approval: id } });
  }, [toBoard, id]);
  if (toBoard) return null;
  // Still asking (a cold start from a notification): the screen's colour, no spinner, until its chat opens.
  if (approval === undefined) return <View style={{ flex: 1, backgroundColor: colors.background }} />;
  return <Redirect href={{ pathname: "/chat/[id]", params: { id: approval.chat!.id, approval: id } }} />;
}
