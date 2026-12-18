// From T3 Code's apps/mobile/src/features/threads/ThreadFeed.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry lifts the feed's rows as T3 draws them: the user bubble with its fold and meta line, the assistant reply
// with its copy, share and time, the run fold ("Worked for 2m · 5 steps", or "Working for 12s" while it runs), and
// the markdown styles. Perry's edits: the rows take plain props, its own data, in place of T3's feed entries; a message already on screen
// doesn't come in again; a row
// can carry a test id and a status in place of the time (a message still on its way); and the list itself is
// Perry's (src/chats/feed.tsx), with T3's settings.
import { haptic } from "~/ui/haptic";
import { useMemo, useState, type ReactNode } from "react";
import { Platform, Pressable, Share, View, type ColorValue } from "react-native";
import Animated, { FadeIn, FadeInDown } from "react-native-reanimated";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { resolveNativeMarkdownTypography } from "../../lib/appearancePreferences";
import { cn } from "../../lib/cn";
import { useGT } from "../../lib/gt";
import type { deriveThreadWorkLogSizing } from "../../lib/layout";
import { flattenThemeColor, themeColorWithContrast } from "../../lib/mobileTheme";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { MobileEnrichedMarkdownText } from "../../native/EnrichedMarkdownText";
import type { NativeMarkdownTextStyle } from "../../native/SelectableMarkdownText.types";
import { CollapsibleUserMessageBody } from "./CollapsibleUserMessageBody";
import { CopyTextButton } from "./CopyTextButton";
import { ThreadDisclosureChevron } from "./thread-work-log";

export const TURN_FOLD_HEIGHT = 42;
export const FEED_PADDING_TOP = 12;
export const USER_BUBBLE_HORIZONTAL_PADDING = 3.5 * 3.5;
export const ASSISTANT_ROW_HORIZONTAL_PADDING = 3.5;
// Virtualization remounts old rows; only newly created content should replay an entrance.
const FRESH_ENTRY_WINDOW_MS = 3_000;
/** Perry: its times are milliseconds. */
export function isFreshTimestamp(at: number): boolean {
  return Number.isFinite(at) && Date.now() - at < FRESH_ENTRY_WINDOW_MS;
}

export interface MarkdownStyleSets {
  readonly user: MarkdownStyleSet;
  readonly assistant: MarkdownStyleSet;
}

export interface MarkdownStyleSet {
  readonly nativeTextStyle: NativeMarkdownTextStyle;
}

/** Perry: memoized on the theme, which T3's compiler does for it. */
export function useMarkdownStyles(): MarkdownStyleSets {
  const { appearance, fontFamilies, monoFontFamily, themeAppearance } = useAppearancePreferences();
  const theme = useUniwindTheme();
  const regularFontFamily = fontFamilies.regular;
  const boldFontFamily = fontFamilies.bold;
  return useMemo(() => {
    const nativeMarkdownTypography = resolveNativeMarkdownTypography(appearance.baseFontSize);
    const markdownBodyColor = theme["--color-md-body"]!;
    const markdownStrongColor = theme["--color-md-strong"]!;
    const markdownLinkColor = theme["--color-md-link"]!;
    const markdownBlockquoteBorder = theme["--color-md-blockquote-border"]!;
    const markdownCodeBg = theme["--color-md-code-bg"]!;
    const markdownCodeText = theme["--color-md-code-text"]!;
    const markdownInlineCodeText = theme["--color-foreground-secondary"]!;
    const markdownHrColor = theme["--color-md-hr"]!;
    // Native chip drawing parses opaque hex only, and this role is translucent.
    const contextChipBorderColor = flattenThemeColor(
      theme["--color-border"]!,
      theme["--color-user-bubble"]!,
    );
    const markdownUserBodyColor = theme["--color-user-bubble-foreground"]!;
    const markdownUserCodeBg = theme["--color-md-user-code-bg"]!;
    const markdownUserCodeText = theme["--color-md-user-code-text"]!;
    const markdownUserInlineCodeText = theme["--color-user-bubble-foreground-muted"]!;
    const markdownUserFenceBg = theme["--color-md-user-fence-bg"]!;
    return {
      user: {
        nativeTextStyle: {
          color: markdownUserBodyColor,
          strongColor: markdownUserBodyColor,
          mutedColor: markdownUserBodyColor,
          linkColor: themeColorWithContrast(markdownLinkColor, theme["--color-user-bubble"]!),
          inlineCodeColor: markdownUserInlineCodeText,
          codeColor: markdownUserCodeText,
          codeBackgroundColor: markdownUserCodeBg,
          codeBlockBackgroundColor: markdownUserFenceBg,
          fileTextColor: markdownUserBodyColor,
          quoteMarkerColor: markdownUserBodyColor,
          dividerColor: markdownUserBodyColor,
          contextChipBorderColor,
          fontSize: nativeMarkdownTypography.fontSize,
          lineHeight: nativeMarkdownTypography.lineHeight,
          headingFontSizes: nativeMarkdownTypography.headingFontSizes,
          fontFamily: regularFontFamily,
          headingFontFamily: boldFontFamily,
          boldFontFamily,
          monoFontFamily,
        },
      },
      assistant: {
        nativeTextStyle: {
          color: markdownBodyColor,
          strongColor: markdownStrongColor,
          mutedColor: markdownBodyColor,
          linkColor: markdownLinkColor,
          inlineCodeColor: markdownInlineCodeText,
          codeColor: markdownCodeText,
          codeBackgroundColor: markdownCodeBg,
          codeBlockBackgroundColor: markdownCodeBg,
          fileTextColor: markdownCodeText,
          quoteMarkerColor: markdownBlockquoteBorder,
          dividerColor: markdownHrColor,
          contextChipBorderColor,
          fontSize: nativeMarkdownTypography.fontSize,
          lineHeight: nativeMarkdownTypography.lineHeight,
          headingFontSizes: nativeMarkdownTypography.headingFontSizes,
          fontFamily: regularFontFamily,
          headingFontFamily: boldFontFamily,
          boldFontFamily,
          monoFontFamily,
        },
      },
    };
    // The theme object is the theme's own: it changes with the appearance.
  }, [appearance.baseFontSize, themeAppearance, theme, regularFontFamily, boldFontFamily, monoFontFamily]);
}

/** The reply actions' size: larger targets on Android, as T3 sizes them. */
export function useReplyActionSize() {
  const { buttonSize, smallIconSize } = useAndroidControlSizing();
  return Platform.OS === "android"
    ? { button: buttonSize, icon: smallIconSize }
    : { button: 28, icon: 13 };
}

export function AssistantShareButton(props: {
  readonly text: string;
  readonly iconColor: ColorValue;
  readonly buttonSize: number;
  readonly iconSize: number;
}) {
  const gt = useGT();
  if (props.text.trim().length === 0) return null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Share response`}
      onPress={() => {
        haptic.select();
        Share.share({ message: props.text }).catch(() => undefined);
      }}
      className="h-7 w-7 items-center justify-center"
      style={
        Platform.OS === "android"
          ? { width: props.buttonSize, height: props.buttonSize }
          : undefined
      }
    >
      <SymbolView
        name="square.and.arrow.up"
        size={props.iconSize}
        tintColor={props.iconColor}
        type="monochrome"
      />
    </Pressable>
  );
}

/**
 * A message from the owner: media above the bubble, the bubble (attachments, then the words, folded when long), and
 * the meta line: the time, or how far the message has got, and Copy.
 */
export function UserMessageRow(props: {
  readonly testID?: string;
  readonly text: string;
  /** The time, or the message's status while it is on its way ("Sending…", "Added to the reply"). */
  readonly metaLabel: string;
  readonly metaTone?: "default" | "danger";
  readonly createdAt: number;
  /** Photos shown on their own, above the bubble. */
  readonly media?: ReactNode;
  /** Files and voice notes, inside the bubble above the words. */
  readonly attachments?: ReactNode;
  /** Under the meta line: Retry and Remove for a message that did not send. */
  readonly footer?: ReactNode;
  readonly maxWidth: number;
  readonly dimmed?: boolean;
  /** It was on screen already: it doesn't come in again. */
  readonly still?: boolean;
  readonly markdownStyles: MarkdownStyleSet;
}) {
  const gt = useGT();
  const theme = useUniwindTheme();
  const userBubbleColor = theme["--color-user-bubble"]!;
  const iconSubtleColor = theme["--color-icon-subtle"]!;
  const [expanded, setExpanded] = useState(false);
  const [enterAnimated] = useState(() => !props.still && isFreshTimestamp(props.createdAt));
  const hasText = props.text.trim().length > 0;
  const hasBubble = hasText || props.attachments !== undefined;
  return (
    <Animated.View
      testID={props.testID}
      // A prompt sits close to its own response; the answer's margin separates turns.
      className="mb-2 items-end"
      {...(enterAnimated ? { entering: FadeInDown.duration(220) } : {})}
      style={props.dimmed ? { opacity: 0.6 } : undefined}
    >
      {props.media ? (
        <View className={hasBubble ? "mb-2 items-end" : "items-end"} style={{ width: props.maxWidth }}>
          {props.media}
        </View>
      ) : null}
      {hasBubble ? (
        <View
          className="min-w-0 rounded-[20px]"
          style={{ backgroundColor: userBubbleColor, maxWidth: props.maxWidth }}
        >
          <View className="gap-2 px-3.5 pb-2.5 pt-2.5">
            {props.attachments}
            {hasText ? (
              <CollapsibleUserMessageBody
                collapsible
                expanded={expanded}
                onToggle={() => setExpanded((open) => !open)}
                bubbleColor={userBubbleColor}
              >
                <MobileEnrichedMarkdownText
                  markdown={props.text}
                  textStyle={props.markdownStyles.nativeTextStyle}
                  preserveSoftBreaks
                />
              </CollapsibleUserMessageBody>
            ) : null}
          </View>
        </View>
      ) : null}
      <View className="mt-1 flex-row items-center justify-end gap-1 pr-0.5">
        <Text
          accessibilityLiveRegion="polite"
          className={cn(
            "font-t3-medium text-xs tabular-nums",
            props.metaTone === "danger" ? "text-danger-foreground" : "text-foreground-secondary",
          )}
        >
          {props.metaLabel}
        </Text>
        {hasText ? (
          <CopyTextButton
            accessibilityLabel={gt`Copy message`}
            text={props.text}
            tintColor={iconSubtleColor}
            buttonSize={28}
            iconSize={13}
          />
        ) : null}
      </View>
      {props.footer}
    </Animated.View>
  );
}

/** A reply: the markdown, its attachments, and once it is done, Copy, Share and the time. */
export function AssistantMessageRow(props: {
  readonly testID?: string;
  readonly markdown: string;
  readonly createdAt: number;
  readonly timeLabel: string;
  readonly showMeta: boolean;
  /** Its words were on screen already, as it was written: it doesn't come in again. */
  readonly still?: boolean;
  readonly attachments?: ReactNode;
  readonly markdownStyles: MarkdownStyleSet;
  /** Perry: the reply drawn by the caller (its words with Perry's media among them); `markdown` is still what Copy and Share give. */
  readonly body?: ReactNode;
}) {
  const gt = useGT();
  const iconSubtleColor = useUniwindTheme()["--color-icon-subtle"]!;
  const replyActionSize = useReplyActionSize();
  const [enterAnimated] = useState(() => !props.still && isFreshTimestamp(props.createdAt));
  if (props.markdown.trim().length === 0 && props.attachments === undefined) return null;
  return (
    <Animated.View
      testID={props.testID}
      className={props.showMeta ? "mb-5 px-1" : "mb-1 px-1"}
      {...(enterAnimated ? { entering: FadeIn.duration(220) } : {})}
    >
      {props.body ?? (props.markdown.trim().length > 0 ? (
        <MobileEnrichedMarkdownText
          markdown={props.markdown}
          textStyle={props.markdownStyles.nativeTextStyle}
        />
      ) : null)}
      {props.attachments}
      {props.showMeta ? (
        <View className="mt-1 flex-row items-center gap-1">
          <CopyTextButton
            accessibilityLabel={gt`Copy message`}
            text={props.markdown}
            tintColor={iconSubtleColor}
            buttonSize={replyActionSize.button}
            iconSize={replyActionSize.icon}
          />
          <AssistantShareButton
            text={props.markdown}
            iconColor={iconSubtleColor}
            buttonSize={replyActionSize.button}
            iconSize={replyActionSize.icon}
          />
          <Text className="font-t3-medium text-xs tabular-nums text-foreground-secondary">
            {props.timeLabel}
          </Text>
        </View>
      ) : null}
    </Animated.View>
  );
}

/** The run fold's row: a hairline under "Worked for…" or "Working for…". */
export function RunFoldRow(props: { readonly children: ReactNode; readonly testID?: string }) {
  return (
    <View testID={props.testID} className="mb-1 flex-row items-center border-b border-border-subtle px-2">
      {props.children}
    </View>
  );
}

export function RunFoldWorking(props: {
  readonly label: string;
  readonly rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
  readonly testID?: string;
}) {
  return (
    <View
      className="min-h-11 min-w-0 flex-1 flex-row items-center"
      style={{ minHeight: Math.max(TURN_FOLD_HEIGHT - 3.5, props.rowSizing.estimatedRowHeight) }}
    >
      <Text
        key={props.rowSizing.textSizeKey}
        numberOfLines={1}
        testID={props.testID}
        className="shrink font-t3-medium text-sm tabular-nums text-foreground-muted"
      >
        {props.label}
      </Text>
    </View>
  );
}

export function RunFoldButton(props: {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly expanded: boolean;
  readonly loading: boolean;
  readonly onToggle: () => void;
  readonly rowSizing: ReturnType<typeof deriveThreadWorkLogSizing>;
  readonly iconColor: ColorValue;
  /** Perry: what the fold opens to, under its row. */
  readonly children?: ReactNode;
}) {
  return (
    <View className="min-w-0 flex-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel}
        accessibilityState={{ expanded: props.expanded, busy: props.loading }}
        onPress={props.onToggle}
        hitSlop={4}
        className="min-h-11 min-w-0 flex-1 flex-row items-center gap-2"
        style={{ minHeight: Math.max(TURN_FOLD_HEIGHT - 3.5, props.rowSizing.estimatedRowHeight) }}
      >
        <Text
          key={props.rowSizing.textSizeKey}
          numberOfLines={1}
          className="shrink font-t3-medium text-sm tabular-nums text-foreground-muted"
        >
          {props.label}
        </Text>
        <ThreadDisclosureChevron
          expanded={props.expanded}
          collapsedDirection="right"
          size={15}
          tintColor={props.iconColor}
        />
      </Pressable>
      {props.loading ? (
        <View
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          className="gap-2 px-1 pb-2"
        >
          {(["40%", "60%", "33%"] as const).map((width) => (
            <View key={width} className="flex-row items-center gap-2">
              <View className="size-3 rounded bg-subtle-strong" />
              <View className="h-2.5 rounded-full bg-subtle-strong" style={{ width }} />
            </View>
          ))}
        </View>
      ) : props.expanded ? (
        props.children
      ) : null}
    </View>
  );
}
