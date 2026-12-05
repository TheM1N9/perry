/**
 * perry://approval/&lt;id&gt; (E52): the approval's chat, where it waits above the composer, or Needs you, opened on
 * that approval, when it has no chat or is not found. Without a pairing the pairing screen shows instead (the
 * screens behind it are guarded, app/_layout.tsx).
 */
import { Redirect, useLocalSearchParams } from "expo-router";
import { useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { usePerry } from "~/perry/provider";
import { Loading } from "~/ui";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function ApprovalLink() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session, connection } = usePerry();
  const offline = connection.status !== "online";
  const approval = useQuery(api.approvals.active, offline ? "skip" : { key: session!.server.key, id });
  // Offline, Needs you says so and shows the approval once Perry answers; a spinner here would wait without a word.
  if (offline) return <Redirect href={{ pathname: "/needs-you", params: { approval: id } }} />;
  if (approval === undefined) return <Loading label="Opening the approval" />;
  return approval?.chat
    ? <Redirect href={{ pathname: "/chat/[id]", params: { id: approval.chat.id, approval: id } }} />
    : <Redirect href={{ pathname: "/needs-you", params: { approval: id } }} />;
}
