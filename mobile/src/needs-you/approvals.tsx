/**
 * An approval in the dashboard's words (components/dashboard/approval-card.tsx): what each kind asks to do, and a
 * change to Brain's lines. T3's approval card (src/t3/features/threads/PendingApprovalCard.tsx) and the Board's rows
 * (src/board/rows.tsx) show them.
 */
import { StyleSheet, View } from "react-native";
import type { PendingApproval } from "@/convex/approvals";
import { space } from "~/theme";
import { Text } from "~/ui";

/** What an approval asks to do, after "wants to"; the Chats list says it too ("Perry wants to run a command"). */
export const APPROVAL_ASKS = { command: "run a command", file: "change files", write: "write a file", browser: "do this in its browser", contact: "talk with someone new", message: "message someone", brain: "change Brain", tool: "confirm a tool request", permission: "use additional computer access" } as const;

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

const styles = StyleSheet.create({
  block: { gap: space[2] },
});
