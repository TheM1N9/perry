// From T3 Code's apps/mobile/src/features/threads/thread-list-v2-items.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry lifts the thread list's row as T3 draws it on a phone: the card with its title (two lines) and the time or
// run status at the top right, the line under it, the divider, the status icons and tones, the section divider and
// the swipe to settle. Perry's edits: the row takes plain props (a chat's title, time, state in words, label, last
// message and search snippet) in place of T3's thread shell, project, provider, branch and pull request; the statuses
// are Perry's, in T3's order (approval, question, working with a spinner and how long, failed or not sent, new
// reply), Working's time ticking each second, in what VoiceOver says too; a working chat keeps full emphasis rather
// than receding; an unseen reply's title is semibold; the line under the title says a chat's kind (a guest, a job) or
// its project after T3's small metadata icon, then what an approval wants or else the last message, in T3's small
// tertiary metadata text, and ends in the engine's logo; the run status takes the time's place on the title's line, as T3's does;
// there is no long-press menu, snooze, pin or archive; and VoiceOver and TalkBack get the swipe's action on the row.
import type { EngineKind } from "@/convex/lib/engines";
import { memo, useCallback, useMemo, useState, type ComponentProps } from "react";
import { Platform, Pressable, useWindowDimensions, View, type TextLayoutEvent } from "react-native";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import { EngineIcon } from "~/chats/engine-icon";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { RowPressable } from "../../components/ui/RowPressable";
import { cn } from "../../lib/cn";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { useSwipeRowDormant } from "../home/swipe-row-activation";
import { ThreadSwipeable } from "../home/thread-swipe-actions";
import {
  THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME,
  THREAD_LIST_V2_ROW_DIVIDERS,
  getThreadListV2RowAppearance,
} from "./thread-list-v2-row-appearance";
import { ThreadSearchMatchExcerpt } from "./thread-search-match";
import { useVisibleSecondClock } from "./use-visible-second-clock";

export type ThreadRowStatusKind = "approval" | "question" | "working" | "failed" | "done";

interface StatusLabel {
  readonly icon: AppSymbolName;
  readonly className: string;
  readonly iconTintClassName: string;
}
const STATUS_LABEL_BY_STATUS: Record<ThreadRowStatusKind, StatusLabel> = {
  approval: {
    icon: "exclamationmark.shield",
    className: "text-warning-foreground",
    iconTintClassName: "accent-warning-foreground",
  },
  // T3's input status.
  question: {
    icon: "questionmark.bubble",
    className: "text-adaptive-indigo-600-300",
    iconTintClassName: "accent-adaptive-indigo-600-300",
  },
  working: {
    icon: "circle.dashed",
    className: "text-adaptive-sky-600-400",
    iconTintClassName: "accent-adaptive-sky-600-400",
  },
  failed: {
    icon: "exclamationmark.circle",
    className: "text-danger-foreground",
    iconTintClassName: "accent-danger-foreground",
  },
  done: {
    icon: "checkmark.circle",
    className: "text-adaptive-emerald-700-300",
    iconTintClassName: "accent-adaptive-emerald-700-300",
  },
};

// Inter Tight's figures are proportional, so a ticking time in it would reflow the row.
const TABULAR_DURATION_STYLE = {
  fontVariant: ["tabular-nums"],
} as const;

/** A row's status: what it is, in the words the row shows ("Approval", "Working"), and when a running time started. */
export type ThreadRowStatusValue = { readonly kind: ThreadRowStatusKind; readonly word: string; readonly since?: number };

/** A running time: "0:08", "1:24", "1:02:05". */
function clockTime(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}

/** T3's ticking duration after the word: only it re-renders each second, on the shared tick, while it shows. */
function ThreadRowDuration(props: { readonly since: number }) {
  const now = useVisibleSecondClock(true);
  return <>{` · ${clockTime(now - props.since)}`}</>;
}

/**
 * A chat row's status: T3's icon and tone, and Perry's word, never a bare coloured dot. Working shows a spinner in
 * place of T3's dashed circle. The row's own label says it for screen readers.
 */
export function ThreadRowStatus(props: { readonly value: ThreadRowStatusValue }) {
  const { kind, word, since } = props.value;
  const label = STATUS_LABEL_BY_STATUS[kind];
  return (
    <View
      className="flex-row items-center gap-1"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      testID={`chat-state-${kind}`}
    >
      {kind === "working" ? (
        <AppActivityIndicator size="small" colorClassName={label.iconTintClassName} style={{ transform: [{ scale: 0.7 }] }} />
      ) : (
        <SymbolView
          name={label.icon}
          size={13}
          tintColorClassName={label.iconTintClassName}
          type="monochrome"
          weight="semibold"
        />
      )}
      <Text className={cn("text-xs font-t3-bold", label.className)} style={TABULAR_DURATION_STYLE}>
        {word}
        {since !== undefined ? <ThreadRowDuration since={since} /> : null}
      </Text>
    </View>
  );
}

/** T3's section divider, as a link: its label, a line, and a chevron (the Settled chats under the list). */
export function ThreadListV2SectionLink(props: {
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly testID?: string;
}) {
  return (
    <Pressable
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      className="mb-1.5 mt-4 min-h-[44px] flex-row items-center gap-2.5 px-5"
      onPress={props.onPress}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <Text className="text-xs font-t3-medium text-foreground-tertiary">{props.label}</Text>
      <View className="h-px flex-1 bg-border" />
      <SymbolView name="chevron.right" size={10} tintColorClassName="accent-foreground-muted" type="monochrome" />
    </Pressable>
  );
}

/** The row's swipe action (Settle or Unsettle), with what VoiceOver and the hint say about it. */
export interface ThreadRowSwipeAction {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly accessibilityLabel: string;
  readonly swipeHint: string;
  readonly onPress: () => void;
}

export const ThreadListV2Row = memo(function ThreadListV2Row(props: {
  /** The chat's id: the swipe's dismissal and its reset follow it. */
  readonly threadKey: string;
  readonly title: string;
  /** Perry is still naming the chat; its title is its first message until then. */
  readonly naming?: boolean;
  readonly unread: boolean;
  readonly status: ThreadRowStatusValue | null;
  readonly timeLabel: string;
  /** What kind of chat it is ("Guest · read only"), or its project, on the line under the title. */
  readonly label?: string;
  /** The small icon before the label, as T3's metadata line has its machine's. */
  readonly labelIcon?: AppSymbolName;
  /** The last message's words, after the label on the line under the title. */
  readonly preview?: string;
  /** What an approval wants, in the preview's place. */
  readonly asks?: string;
  /** Its engine's logo, at the line's end. */
  readonly engine?: EngineKind;
  readonly pinned?: boolean;
  /** With a search: the words around the match, the searched ones lit up. */
  readonly snippet?: string;
  readonly searchQuery?: string;
  /** What VoiceOver says; for a working chat, from its time now (the same second clock as the time it shows). */
  readonly accessibilityLabel: string | ((now: number) => string);
  /** Said after the label: what a tap does and what a swipe does, or why the chat can't be swiped. */
  readonly accessibilityHint: string;
  readonly testID?: string;
  readonly disabled?: boolean;
  readonly showTrailingDivider?: boolean;
  readonly onPress: () => void;
  readonly swipeAction: ThreadRowSwipeAction | null;
  /**
   * Changes whenever the chat is settled or brought back, so a row the list reuses for it isn't left dismissed (T3
   * keys this on the thread's settled and unsettled times).
   */
  readonly resetKey?: string;
  readonly fullSwipeWidth?: number;
  readonly onSwipeableWillOpen: (methods: SwipeableMethods, threadKey: string) => void;
  readonly onSwipeableClose: (methods: SwipeableMethods, threadKey: string) => void;
  readonly activationKey?: string;
  readonly simultaneousSwipeGesture?: ComponentProps<typeof ThreadSwipeable>["simultaneousWith"];
}) {
  const { width: windowWidth } = useWindowDimensions();
  const metrics = useThreadRowMetrics();
  const theme = useUniwindTheme();
  const rowAppearance = getThreadListV2RowAppearance(theme);
  const dormant = useSwipeRowDormant(props.activationKey);
  const { swipeAction, onPress } = props;
  const status = props.status;
  // Only a working row ticks, and only while its label reads the time.
  const labelNow = useVisibleSecondClock(typeof props.accessibilityLabel === "function");
  const accessibilityLabel = typeof props.accessibilityLabel === "function" ? props.accessibilityLabel(labelNow) : props.accessibilityLabel;
  const rowAccessibilityActions = useMemo(
    () => (swipeAction ? [{ name: "swipeAction", label: swipeAction.label }] : []),
    [swipeAction],
  );
  const titleClassName = cn(
    "text-base",
    props.unread ? "font-t3-semibold" : "font-t3-medium",
    rowAppearance.foregroundClassName,
    props.naming && "opacity-55",
  );
  const tone = {
    text: rowAppearance.tertiaryForegroundClassName,
    time: rowAppearance.tertiaryForegroundClassName,
  };
  const time = props.timeLabel ? (
    <Text className={cn("text-xs tabular-nums", tone.time)}>{props.timeLabel}</Text>
  ) : null;
  // T3's mobile layout: the title and the time on top, the run status in the time's place; under it the chat's kind or
  // project, or what an approval wants, after its small icon, then the last message, and the engine at the end.
  const words = props.asks ?? props.preview;
  const secondLine = Boolean(props.label || words || props.engine);
  const cardContent = (
    <>
      <View>
        <View className="flex-row items-start gap-2" style={{ minHeight: metrics.titleLineHeight }}>
          <View className="min-w-0 flex-1">
            <Text className={titleClassName} numberOfLines={2} onTextLayout={metrics.onTitleTextLayout}>
              {props.title}
            </Text>
          </View>
          <View className="ml-auto flex-row items-center gap-1.5" style={{ minHeight: metrics.titleLineHeight }}>
            {props.pinned ? (
              <SymbolView name="pin" size={11} tintColorClassName={rowAppearance.mutedIconTintClassName} type="monochrome" />
            ) : null}
            {status ? <ThreadRowStatus value={status} /> : time}
          </View>
        </View>
        {props.snippet ? (
          <View className="mt-1">
            <ThreadSearchMatchExcerpt snippet={props.snippet} query={props.searchQuery ?? ""} />
          </View>
        ) : null}
      </View>
      {secondLine ? (
        <View className="mt-1 flex-row items-center gap-1" style={{ minHeight: metrics.metadataLineHeight }}>
          {props.label && props.labelIcon ? (
            <SymbolView name={props.labelIcon} size={metrics.machineIconSize} tintColorClassName={rowAppearance.tertiaryIconTintClassName} type="monochrome" />
          ) : null}
          {/* Each part carries the tone: a nested text takes AppText's foreground colour, not its parent's. */}
          <Text className={cn("min-w-0 flex-1 text-xs", rowAppearance.tertiaryForegroundClassName)} numberOfLines={1}>
            {props.label}
            {props.label && words ? " · " : null}
            {props.asks ? <Text className="text-xs text-warning-foreground">{props.asks}</Text> : props.preview}
          </Text>
          {props.engine ? <View className="ml-1"><EngineIcon engine={props.engine} size={metrics.machineIconSize + 1} /></View> : null}
        </View>
      ) : null}
    </>
  );
  const handleAccessibilityAction = useCallback(
    (event: { nativeEvent: { actionName: string } }) => {
      if (event.nativeEvent.actionName === "swipeAction") swipeAction?.onPress();
    },
    [swipeAction],
  );
  const rowContent = (close: () => void) => (
    <RowPressable
      testID={props.testID}
      interactionClassName={rowAppearance.interactionClassName}
      interactionOpacity={rowAppearance.interactionOpacity}
      className={rowAppearance.className}
      accessibilityHint={props.accessibilityHint}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled === true }}
      accessibilityActions={rowAccessibilityActions}
      onAccessibilityAction={handleAccessibilityAction}
      disabled={props.disabled}
      onPress={() => {
        close();
        onPress();
      }}
    >
      <View>
        <View className={THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME}>{cardContent}</View>
        {THREAD_LIST_V2_ROW_DIVIDERS && props.showTrailingDivider !== false ? (
          <View className="ml-5 h-px bg-border-subtle" />
        ) : null}
      </View>
    </RowPressable>
  );
  if (!swipeAction) return <View>{rowContent(() => {})}</View>;
  return (
    <View collapsable={false} testID="swipe-row">
      <ThreadSwipeable
        dormant={dormant}
        threadKey={props.threadKey}
        backgroundColor={rowAppearance.swipeBackgroundColor}
        enableTrackpadSwipe
        fullSwipeAction="primary"
        fullSwipeWidth={props.fullSwipeWidth ?? windowWidth - 32}
        listAnimatesLayout
        onSwipeableClose={props.onSwipeableClose}
        onSwipeableWillOpen={props.onSwipeableWillOpen}
        primaryAction={swipeAction}
        secondaryAction={null}
        resetKey={`${props.threadKey}:${swipeAction.label}:${props.resetKey ?? ""}`}
        simultaneousWith={props.simultaneousSwipeGesture}
        threadTitle={props.title}
      >
        {(close) => rowContent(close)}
      </ThreadSwipeable>
    </View>
  );
});

export type ThreadRowMetrics = ReturnType<typeof useThreadRowMetrics>;

export function useThreadRowMetrics() {
  const { fontScale } = useWindowDimensions();
  const titleTypography = useScaledTextRole("body");
  const metadataTypography = useScaledTextRole("label");
  // Android's nonlinear system text scaling can differ from the fontScale estimate.
  const [androidTitleLineHeight, setTitleLineHeight] = useState(titleTypography.lineHeight * fontScale);
  const titleLineHeight = Platform.OS === "android" ? androidTitleLineHeight : titleTypography.lineHeight * fontScale;
  return {
    titleLineHeight,
    metadataLineHeight: metadataTypography.lineHeight * fontScale,
    machineIconSize: metadataTypography.fontSize * fontScale,
    onTitleTextLayout:
      Platform.OS === "android"
        ? ({ nativeEvent }: TextLayoutEvent) => {
            const firstLine = nativeEvent.lines[0];
            if (firstLine && Math.abs(firstLine.height - titleLineHeight) > 0.5) {
              setTitleLineHeight(firstLine.height);
            }
          }
        : undefined,
  };
}

