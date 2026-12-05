// From T3 Code's apps/mobile/src/features/threads/PendingApprovalCard.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: it takes Perry's approval (convex/approvals.ts) and asks in Needs you's words: who wants to do what, the
// command or change as it will run, its folder, paths, details and reviewer, a change to Brain as Needs you shows it,
// and when it is declined if nobody answers. Its choices are Perry's (allow once, always allow where a rule can be
// saved, decline), with how many more wait in this chat; the provider-process, push-hooks and full-access notes go.
import { Button } from "../../components/ui/Button";
import type { PendingApproval } from "@/convex/approvals";
import { dueLabel } from "@/lib/when";
import { KIND, Proposal } from "~/needs-you/approvals";
import { T, useGT } from "../../lib/gt";
import { ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";

export type ApprovalDecision = "approve" | "always" | "decline";

export interface PendingApprovalCardProps {
  /** Connected to Perry: an answer can be sent. */
  readonly canOperateThread: boolean;
  readonly approval: PendingApproval;
  /** How many approvals wait in this chat, this one among them. */
  readonly count: number;
  readonly respondingApprovalId: string | null;
  readonly onRespond: (requestId: string, decision: ApprovalDecision) => Promise<unknown>;
}

export function PendingApprovalCard(props: PendingApprovalCardProps) {
  const gt = useGT();
  const { approval } = props;
  const proposal = approval.proposal;
  const options: ReadonlyArray<{ decision: ApprovalDecision; label: string }> = [
    {
      decision: "approve",
      label: proposal
        ? gt`Apply change`
        : approval.kind === "write" || approval.kind === "file"
          ? gt`Allow this write once`
          : gt`Allow once`,
    },
    ...(approval.alwaysAllow ? [{ decision: "always" as const, label: gt`Always allow this rule` }] : []),
    { decision: "decline", label: gt`Decline` },
  ];
  const warning = approval.alwaysAllow ? gt`Always allow saves a rule for ${approval.alwaysAllow}.` : null;
  const disabled = props.respondingApprovalId === approval.id;
  return (
    <View testID="approval-dock" className="gap-2.5 rounded-[20px] border border-border bg-card-alt p-4">
      <View className="flex-row items-center gap-2">
        <Text className="flex-1 font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
          <T>Approval needed</T>
        </Text>
        {props.count > 1 ? (
          <Text className="font-sans text-xs text-foreground-muted">{gt`1 of ${props.count}`}</Text>
        ) : null}
      </View>
      <Text className="font-t3-bold text-lg text-foreground">
        {approval.runner} wants to {KIND[approval.kind]}
      </Text>
      {proposal ? (
        <Proposal approval={{ ...approval, proposal }} />
      ) : (
        <>
          <ApprovalTextScroll text={approval.title} />
          {approval.cwd ? (
            <View className="gap-0.5">
              <Text className="font-sans text-xs text-foreground-muted">
                <T>Working folder</T>
              </Text>
              <Text selectable className="font-mono text-sm text-foreground">
                {approval.cwd}
              </Text>
            </View>
          ) : null}
          {approval.paths?.length ? (
            <View className="gap-0.5">
              <Text className="font-sans text-xs text-foreground-muted">
                <T>Affected paths</T>
              </Text>
              {approval.paths.map((path, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- paths never reorder and two may read alike
                <Text key={`${index}:${path}`} selectable className="font-mono text-sm text-foreground">
                  {path}
                </Text>
              ))}
            </View>
          ) : null}
          {approval.detail ? (
            <Text selectable className="font-sans text-sm leading-normal text-foreground-secondary">
              {approval.detail}
            </Text>
          ) : null}
          {approval.review ? (
            <Text className="font-sans text-sm leading-normal text-foreground">
              {gt`Reviewer: ${approval.review.verdict}.`}{" "}
              <Text className="text-foreground-muted">{approval.review.reason}</Text>
            </Text>
          ) : null}
        </>
      )}
      {/* The server's time, not a countdown on the phone's clock (E22). */}
      <Text className="font-sans text-xs leading-normal text-foreground-muted">
        {gt`Unanswered, it is declined at ${dueLabel(approval.expiresAt)}.`}
      </Text>
      {warning ? (
        <Text className="font-sans text-xs leading-normal text-warning-foreground">{warning}</Text>
      ) : null}
      <View className="gap-2">
        {options.map((option) => (
          <Button
            key={option.decision}
            label={option.label}
            tone={
              option.decision === "approve"
                ? "primary"
                : option.decision === "decline"
                  ? "danger"
                  : "secondary"
            }
            disabled={disabled || !props.canOperateThread}
            onPress={() => void props.onRespond(approval.id, option.decision)}
            fullWidth
          />
        ))}
      </View>
      {!props.canOperateThread ? (
        <Text className="font-sans text-xs text-foreground-muted">
          <T>You can answer once Perry is connected.</T>
        </Text>
      ) : null}
    </View>
  );
}

/**
 * What it will run, in a box that scrolls on its own when it is long, so the note and the buttons stay within reach.
 */
function ApprovalTextScroll(props: { readonly text: string }) {
  return (
    <ScrollView className="max-h-40 rounded-xl bg-subtle px-3 py-2.5" nestedScrollEnabled>
      <Text selectable className="font-mono text-sm leading-normal text-foreground">
        {props.text}
      </Text>
    </ScrollView>
  );
}
