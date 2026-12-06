/** Approvals, as the dashboard's card shows them (components/dashboard/approval-card.tsx). */
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useConvex, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { PendingApproval } from "@/convex/approvals";
import { dueLabel } from "@/lib/when";
import { usePerry } from "~/perry/provider";
import { usePush } from "~/push/push";
import { radius, space, useColors } from "~/theme";
import { Button, Loading, Text } from "~/ui";
import { decide, describeSettled } from "./decide";
import { Card, OpenChat } from "./parts";

/** What an approval asks to do, after "wants to"; the Chats list says it too ("Perry wants to run a command"). */
export const APPROVAL_ASKS = { command: "run a command", file: "change files", write: "write a file", browser: "do this in its browser", contact: "talk with someone new", message: "message someone", brain: "change Brain", tool: "confirm a tool request", permission: "use additional computer access" } as const;

type Choice = "approve" | "decline" | "always";

/** The lines a change to Brain would turn into other lines, or move. */
export function Proposal({ approval }: { approval: PendingApproval & { proposal: NonNullable<PendingApproval["proposal"]> } }) {
  const { proposal } = approval;
  const moves = proposal.kind === "move" || proposal.kind === "split" || proposal.kind === "mergePages";
  return (
    <View style={styles.block}>
      <Text>{approval.title}{proposal.page ? ` · ${proposal.page.title}` : ""}</Text>
      {approval.detail ? <Text variant="muted">{approval.detail.split("\n\n")[0]}</Text> : null}
      {proposal.before.length > 0 ? (
        <View>
          <Text variant="muted">{proposal.kind === "rollup" || proposal.kind === "infer" || proposal.kind === "topic" ? "From" : moves ? "Lines" : "Now"}</Text>
          {proposal.before.map((line, index) => <Text key={index} variant="muted" selectable>{line}</Text>)}
        </View>
      ) : null}
      <View>
        <Text variant="muted">{moves ? "Goes to" : proposal.kind === "rollup" ? "Summary" : proposal.kind === "infer" || proposal.kind === "outside" ? "Adds" : proposal.kind === "topic" ? `A new page, ${proposal.title ?? ""}` : "After"}</Text>
        {moves
          ? <Text>{proposal.target ? proposal.target.title : `A new page, ${proposal.title ?? ""}`}{proposal.targetSection ? ` › ${proposal.targetSection}` : ""}</Text>
          : proposal.after.map((line, index) => <Text key={index} selectable>{line}</Text>)}
      </View>
    </View>
  );
}

export function ApprovalCard({ approval, focused }: { approval: PendingApproval; focused?: boolean }) {
  const client = useConvex();
  const { key } = usePerry().session!.server;
  const { say } = usePush();
  const colors = useColors();
  const [answering, setAnswering] = useState<Choice | null>(null);
  const proposal = approval.proposal;

  const answer = async (choice: Choice) => {
    if (answering !== null) return;
    setAnswering(choice);
    say(await decide(client, key, approval, choice));
    setAnswering(null);
  };

  return (
    <Card focused={focused} label={`${approval.runner} wants to ${APPROVAL_ASKS[approval.kind]}`}>
      <View>
        <Text variant="heading">{approval.runner} wants to {APPROVAL_ASKS[approval.kind]}</Text>
        {approval.chat ? <Text variant="muted">in {approval.chat.title}</Text> : null}
        {approval.chat ? <OpenChat id={approval.chat.id} /> : null}
        {/* The server's time, not a countdown on the phone's clock (E22). */}
        <Text variant="muted">Unanswered, it is declined at {dueLabel(approval.expiresAt)}.</Text>
      </View>
      {proposal ? <Proposal approval={{ ...approval, proposal }} /> : (
        <View style={styles.block}>
          <View style={[styles.code, { backgroundColor: colors.muted }]}><Text variant="mono" selectable>{approval.title}</Text></View>
          {approval.cwd ? <View><Text variant="muted">Working folder</Text><Text variant="mono" selectable>{approval.cwd}</Text></View> : null}
          {approval.paths?.length ? <View><Text variant="muted">Affected paths</Text>{approval.paths.map((path, index) => <Text key={`${index}:${path}`} variant="mono" selectable>{path}</Text>)}</View> : null}
          {approval.detail ? <Text variant="muted" selectable>{approval.detail}</Text> : null}
          {approval.review ? <Text>Reviewer: {approval.review.verdict}. <Text variant="muted">{approval.review.reason}</Text></Text> : null}
        </View>
      )}
      <Text variant="muted">{proposal ? "Applies the displayed change. You can undo it in Brain." : "Allow once applies only to this request and does not save a permission rule."}</Text>
      <View style={styles.buttons}>
        <View style={styles.button}><Button variant="secondary" label="Decline" busy={answering === "decline"} disabled={answering !== null} onPress={() => void answer("decline")} /></View>
        <View style={styles.button}><Button label={proposal ? "Apply change" : approval.kind === "write" || approval.kind === "file" ? "Allow this write once" : "Allow once"} busy={answering === "approve"} disabled={answering !== null} onPress={() => void answer("approve")} /></View>
      </View>
      {approval.alwaysAllow ? (
        <View style={styles.block}>
          <Text variant="muted">Always allow saves a rule for {approval.alwaysAllow}.</Text>
          <Button variant="secondary" label="Always allow this rule" busy={answering === "always"} disabled={answering !== null} onPress={() => void answer("always")} />
        </View>
      ) : null}
    </Card>
  );
}

/** The approval a notification or link opened: to answer, or what became of it. */
export function FocusedApproval({ id }: { id: string }) {
  const { key } = usePerry().session!.server;
  const approval = useQuery(api.approvals.active, { key, id });
  const recent = useQuery(api.approvals.recent, approval === null ? { key } : "skip");
  if (approval) return <ApprovalCard approval={approval} focused />;
  if (approval === undefined || recent === undefined) return <Loading label="Opening the approval" />;
  return <Card focused><Text>{describeSettled(recent.find((row) => row.id === id))}</Text></Card>;
}

const styles = StyleSheet.create({
  block: { gap: space[2] },
  code: { borderRadius: radius.lg, padding: space[3] },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  button: { flexGrow: 1, flexBasis: 120 },
});
