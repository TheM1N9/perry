// From T3 Code's apps/mobile/src/features/threads/PendingApprovalCard.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: it takes Perry's approval (convex/approvals.ts) and asks in Needs you's words: who wants to do what, the
// command or change as it will run, its folder, paths, details and reviewer, a change to Brain as Needs you shows it,
// and when it is declined if nobody answers. Its choices are Perry's (allow once, always allow where a rule can be
// saved, decline), with how many more wait in this chat; the provider-process, push-hooks and full-access notes go.
// Only the details scroll, under the height the screen gives the card (`maxHeight`), so the buttons always show; the
// command sits on a grouped surface, and Always allow is outlined on one, as the secondary tone draws nothing on the
// card in Perry's dark theme. A rule's folder, already shown, is "this folder", and what it saves sits with the buttons.
import { Button } from "../../components/ui/Button";
import type { PendingApproval } from "@/convex/approvals";
import { dueLabel } from "@/lib/when";
import { APPROVAL_ASKS, Proposal } from "~/needs-you/approvals";
import { T, useGT } from "../../lib/gt";
import { type ComponentRef, useRef } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Animated, { type DerivedValue, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { cn } from "../../lib/cn";

import { AppText, AppText as Text } from "../../components/ui/AppText";

export type ApprovalDecision = "approve" | "always" | "decline";

/** The details never shrink below about three lines, so there is something to scroll. */
const MIN_DETAILS_HEIGHT = 64;

export interface PendingApprovalCardProps {
  /** Connected to Perry: an answer can be sent. */
  readonly canOperateThread: boolean;
  readonly approval: PendingApproval;
  /** How many approvals wait in this chat, this one among them. */
  readonly count: number;
  readonly respondingApprovalId: string | null;
  readonly onRespond: (requestId: string, decision: ApprovalDecision) => Promise<unknown>;
  /** The room for the card: the details scroll within what is left beside the buttons, which always show. */
  readonly maxHeight?: DerivedValue<number>;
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
  // The server words a rule with its folder ("this exact command in /a/long/path"), which the card shows above it.
  const folder = approval.cwd ? ` in ${approval.cwd}` : null;
  const rule = approval.alwaysAllow && folder && !proposal && approval.alwaysAllow.endsWith(folder)
    ? `${approval.alwaysAllow.slice(0, -folder.length)} in this folder`
    : approval.alwaysAllow;
  const warning = rule ? gt`Always allow saves a rule for ${rule}.` : null;
  const disabled = props.respondingApprovalId === approval.id;
  // A details box cut short by the keyboard shows its scroll bar for a moment, so it reads as more to scroll.
  const details = useRef<ComponentRef<typeof ScrollView>>(null);
  const sizes = useRef({ box: 0, content: 0, card: 0, flashed: false });
  // What never scrolls (the heading, the buttons) keeps its height, with a few lines of details, however little room.
  const fixed = useSharedValue(0);
  const measure = () => { if (sizes.current.card > 0) fixed.set(Math.max(0, sizes.current.card - sizes.current.box)); };
  const { maxHeight } = props;
  const heightStyle = useAnimatedStyle(() => maxHeight ? { maxHeight: Math.max(maxHeight.value, fixed.value + MIN_DETAILS_HEIGHT) } : {});
  const cue = () => {
    const size = sizes.current;
    if (size.content <= size.box + 1) size.flashed = false;
    else if (size.box > 0 && !size.flashed) {
      size.flashed = true;
      details.current?.flashScrollIndicators();
    }
  };
  return (
    <Animated.View
      testID="approval-dock"
      className="gap-2.5 rounded-[20px] border border-border bg-card-alt p-4"
      style={heightStyle}
      onLayout={(event) => { sizes.current.card = event.nativeEvent.layout.height; measure(); }}
    >
      <View className="flex-row items-center gap-2">
        <Text className="flex-1 font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
          <T>Approval needed</T>
        </Text>
        {props.count > 1 ? (
          <Text className="font-sans text-xs text-foreground-muted">{gt`1 of ${props.count}`}</Text>
        ) : null}
      </View>
      <Text className="font-t3-bold text-lg text-foreground">
        {approval.runner} wants to {APPROVAL_ASKS[approval.kind]}
      </Text>
      <ScrollView
        ref={details}
        bounces={false}
        className="min-h-0"
        contentContainerClassName="gap-2.5"
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        persistentScrollbar
        showsVerticalScrollIndicator
        style={{ flexShrink: 1 }}
        onLayout={(event) => { sizes.current.box = event.nativeEvent.layout.height; measure(); cue(); }}
        onContentSizeChange={(_width, height) => { sizes.current.content = height; cue(); }}
      >
        {proposal ? (
          <Proposal approval={{ ...approval, proposal }} />
        ) : (
          <>
            <View className="rounded-xl border border-input-border bg-grouped-card px-3 py-2.5">
              <Text selectable className="font-mono text-sm leading-normal text-foreground">
                {approval.title}
              </Text>
            </View>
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
      </ScrollView>
      <View className="gap-2">
        {/* With the buttons, not in the details: what Always allow saves stays in view when the details scroll. */}
        {warning ? (
          <Text className="font-sans text-xs leading-normal text-warning-foreground">{warning}</Text>
        ) : null}
        {options.map((option) => option.decision === "always" ? (
          <OutlinedButton
            key={option.decision}
            label={option.label}
            disabled={disabled || !props.canOperateThread}
            onPress={() => void props.onRespond(approval.id, option.decision)}
          />
        ) : (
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
    </Animated.View>
  );
}

/** T3's Button at its secondary tone and size, outlined on a surface that shows on the card in both themes. */
function OutlinedButton(props: { readonly label: string; readonly disabled: boolean; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "min-h-[44px] w-full flex-row items-center justify-center gap-2 rounded-full border px-6 active:opacity-70 android:min-h-[48px]",
        props.disabled ? "border-border bg-subtle-strong" : "border-input-border bg-user-bubble",
      )}
    >
      <AppText
        className={cn(
          "min-w-0 shrink text-center font-t3-medium",
          props.disabled ? "text-foreground-muted" : "text-secondary-foreground",
        )}
      >
        {props.label}
      </AppText>
    </Pressable>
  );
}
