// From T3 Code's apps/mobile/src/features/threads/PendingUserInputCard.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: it takes Perry's questions (a reply's, convex/questions.ts, or a task's) and asks in Perry's words; a
// choice and an answer of your own are read through the caller (Needs you's logic, ~/needs-you/questions.tsx); the
// question shows as plain selectable text with a task's details under it (no markdown, links or text direction); the
// answer box is lifted from T3's QuestionAttachments.tsx without attachments, which Perry's questions don't carry;
// there is no Dismiss, and a failed answer says so in the card. In a browser, as on Android, the card takes its room
// in the page rather than rising over the messages. A focused answer box scrolls whole into view inside the card, as
// the keyboard shrinks it.
import { Button } from "../../components/ui/Button";
import { T, useGT } from "../../lib/gt";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, View, type LayoutChangeEvent, type TextInputInstance } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type DerivedValue,
  type SharedValue,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { cn } from "../../lib/cn";

/** iOS lets the card rise over what is above it; elsewhere a touch outside its parent is lost, so it takes its room. */
const IN_FLOW = Platform.OS !== "ios";
/** Room kept under a focused answer box when it is scrolled into view. */
const REVEAL_GAP = 12;

export interface PendingUserInputQuestion {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  /** More of what was asked, under the question. */
  readonly details?: string;
  readonly options: ReadonlyArray<{ readonly label: string; readonly description?: string }>;
  readonly multiSelect?: boolean;
  readonly allowCustomAnswer?: boolean;
}

export interface PendingUserInput {
  readonly requestId: string;
  readonly questions: ReadonlyArray<PendingUserInputQuestion>;
}

export interface PendingUserInputCardProps {
  /** Connected to Perry: an answer can be sent. */
  readonly canOperateThread: boolean;
  readonly pendingUserInput: PendingUserInput;
  readonly maxHeight: DerivedValue<number>;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onStopThread?: () => void;
  readonly cardProgress: SharedValue<number>;
  readonly cardCoverage: SharedValue<number>;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
  readonly onInputFocusChange?: (focused: boolean) => void;
  readonly isOptionSelected: (question: PendingUserInputQuestion, value: string) => boolean;
  readonly customAnswer: (question: PendingUserInputQuestion) => string;
  /** Every question answered: Continue sends them. */
  readonly answered: boolean;
  readonly responding: boolean;
  /** Why the last answer did not go. */
  readonly error?: string | null;
  readonly onSelectOption: (question: PendingUserInputQuestion, value: string) => void;
  readonly onChangeCustomAnswer: (question: PendingUserInputQuestion, customAnswer: string) => void;
  readonly onSubmit: () => Promise<unknown>;
}

function QuestionText(props: { readonly text: string; readonly muted?: boolean }) {
  return (
    <Text
      selectable
      className={cn(
        "font-sans text-base leading-normal",
        props.muted ? "text-sm text-foreground-muted" : "text-foreground",
      )}
    >
      {props.text}
    </Text>
  );
}

export function PendingUserInputCard(props: PendingUserInputCardProps) {
  const gt = useGT();
  const questionCount = props.pendingUserInput.questions.length;
  const isResponding = props.responding;
  const responseDisabled = isResponding || !props.canOperateThread;

  const { cardCoverage, cardProgress, maxHeight } = props;
  const barHeightRef = useRef(0);
  const cardHeightRef = useRef(0);
  const cardHeight = useSharedValue(0);
  const notifyCoverage = () => {
    // The card resizes with the keyboard every frame, so easing each sample would leave the
    // feed inset and floating controls trailing it.
    cardCoverage.set(Math.max(0, cardHeightRef.current - barHeightRef.current));
  };
  const handleBarLayout = (event: LayoutChangeEvent) => {
    barHeightRef.current = event.nativeEvent.layout.height;
    notifyCoverage();
  };
  const handleCardLayout = (event: LayoutChangeEvent) => {
    cardHeightRef.current = event.nativeEvent.layout.height;
    cardHeight.set(event.nativeEvent.layout.height);
    notifyCoverage();
  };
  const cardAnimatedStyle = useAnimatedStyle(() => {
    const progress = cardProgress.value;
    const travel = IN_FLOW ? cardCoverage.value : cardHeight.value;
    return {
      maxHeight: maxHeight.value,
      opacity: IN_FLOW
        ? Math.min(1, (progress * cardHeight.value) / Math.max(1, cardHeight.value - travel))
        : 1,
      transform: [{ translateY: (1 - progress) * travel }],
    };
  });
  // Android hit-tests inside the parent; its height is also the space the card takes below the feed.
  const androidBoundsStyle = useAnimatedStyle(() => ({
    paddingTop: cardCoverage.value * cardProgress.value,
  }));
  const overlayHeightStyle = useAnimatedStyle(() => ({ height: maxHeight.value }));

  // Where each question and its answer box sit in the scroll, so the focused box can be kept in view.
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const view = useRef({ height: 0, y: 0, focused: null as string | null });
  const blocks = useRef(new Map<string, number>());
  const boxes = useRef(new Map<string, { y: number; height: number }>());
  const reveal = (animated: boolean) => {
    const { focused, height, y } = view.current;
    const box = focused ? boxes.current.get(focused) : undefined;
    if (!focused || !box || height <= 0) return;
    const top = (blocks.current.get(focused) ?? 0) + box.y;
    const bottom = top + box.height + REVEAL_GAP;
    if (bottom > y + height) scroll.current?.scrollTo({ y: Math.max(0, Math.min(top - REVEAL_GAP, bottom - height)), animated });
    else if (top < y) scroll.current?.scrollTo({ y: Math.max(0, top - REVEAL_GAP), animated });
  };

  const stopButton = props.onStopThread ? (
    <ControlPill
      accessibilityLabel={gt`Stop the reply`}
      icon="stop.fill"
      variant="danger"
      className="h-9 w-9"
      disabled={!props.canOperateThread}
      onPress={props.onStopThread}
    />
  ) : null;
  const countLabel = questionCount === 1 ? gt`1 question` : gt`${questionCount} questions`;
  const bar = (
    <View
      onLayout={handleBarLayout}
      pointerEvents={props.collapsed ? "auto" : "none"}
      accessibilityElementsHidden={!props.collapsed}
      importantForAccessibility={props.collapsed ? "auto" : "no-hide-descendants"}
      className="flex-row items-center gap-2 rounded-full border border-border bg-card-alt py-1.5 pl-4 pr-1.5"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={questionCount === 1 ? gt`Show Perry's question` : gt`Show Perry's ${questionCount} questions`}
        onPress={props.onToggleCollapsed}
        className="min-h-10 flex-1 flex-row items-center gap-2 active:opacity-70"
      >
        <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
          <T>Perry asks</T>
        </Text>
        <Text className="font-sans text-xs text-foreground-muted">{countLabel}</Text>
        <View className="flex-1" />
        <SymbolView
          name="chevron.up"
          size={12}
          tintColorClassName={"accent-icon-subtle"}
          type="monochrome"
        />
      </Pressable>
      {stopButton}
    </View>
  );
  const card = (
    <Animated.View
      testID="question-dock"
      onLayout={handleCardLayout}
      pointerEvents={props.collapsed ? "none" : "auto"}
      accessibilityElementsHidden={props.collapsed}
      importantForAccessibility={props.collapsed ? "no-hide-descendants" : "auto"}
      className="overflow-hidden gap-2.5 rounded-[20px] border border-border bg-card-alt p-4"
      style={cardAnimatedStyle}
    >
      <View className="flex-row items-start gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Hide the questions`}
          onPress={props.onToggleCollapsed}
          className="flex-1 flex-row items-start gap-2"
        >
          <View className="flex-1 gap-2.5">
            <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
              <T>Perry asks</T>
            </Text>
            <Text className="font-t3-bold text-lg text-foreground">
              <T>Answer to let Perry carry on</T>
            </Text>
          </View>
          <View className="h-8 w-8 items-center justify-center rounded-full bg-subtle-strong">
            <SymbolView
              name="chevron.down"
              size={13}
              tintColorClassName={"accent-icon-subtle"}
              type="monochrome"
            />
          </View>
        </Pressable>
        {stopButton}
      </View>
      <ScrollView
        ref={scroll}
        bounces={false}
        className="min-h-0"
        contentContainerClassName="gap-2.5 pb-3"
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        showsVerticalScrollIndicator
        scrollEventThrottle={16}
        style={{ flexShrink: 1 }}
        onScroll={(event) => { view.current.y = event.nativeEvent.contentOffset.y; }}
        onLayout={(event) => {
          // The keyboard shrinks the card: keep the box being typed in whole.
          view.current.height = event.nativeEvent.layout.height;
          reveal(false);
        }}
      >
        {props.pendingUserInput.questions.map((question) => {
          return (
            <View
              key={question.id}
              className="gap-2 pt-1"
              onLayout={(event) => { blocks.current.set(question.id, event.nativeEvent.layout.y); }}
            >
              {question.header ? (
                <Text className="font-t3-bold text-xs uppercase tracking-[1px] text-foreground-muted">
                  {question.header}
                </Text>
              ) : null}
              <QuestionText text={question.question} />
              {question.details ? <QuestionText text={question.details} muted /> : null}
              <View className="gap-2">
                {question.options.map((option) => {
                  const optionValue = option.label.trim();
                  const selected = props.isOptionSelected(question, optionValue);
                  const description =
                    option.description !== option.label ? option.description : undefined;
                  return (
                    <View key={optionValue} className="gap-1.5">
                      <Pressable
                        accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                        accessibilityState={{ checked: selected, disabled: responseDisabled }}
                        disabled={responseDisabled}
                        className={cn(
                          "min-h-12 w-full rounded-2xl border px-3.5 py-3",
                          selected ? "border-primary bg-primary/10" : "border-border bg-input",
                        )}
                        onPress={() => props.onSelectOption(question, optionValue)}
                      >
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text
                            className={cn(
                              "font-t3-bold text-sm",
                              selected ? "text-foreground" : "text-foreground-secondary",
                            )}
                          >
                            {option.label}
                          </Text>
                          {description ? (
                            <Text className="font-sans text-sm leading-5 text-foreground-muted">
                              {description}
                            </Text>
                          ) : null}
                        </View>
                      </Pressable>
                    </View>
                  );
                })}
              </View>
              {question.allowCustomAnswer !== false ? (
                <QuestionAnswerInput
                  key={`${props.pendingUserInput.requestId}:${question.id}`}
                  label={question.header ? gt`Your answer to ${question.header}` : gt`Your answer`}
                  placeholder={question.options.length ? gt`Or type your own answer` : gt`Your answer`}
                  disabled={responseDisabled}
                  value={props.customAnswer(question)}
                  onChangeText={(value) => props.onChangeCustomAnswer(question, value)}
                  onInputFocusChange={(focused) => {
                    if (focused) view.current.focused = question.id;
                    else if (view.current.focused === question.id) view.current.focused = null;
                    props.onInputFocusChange?.(focused);
                    if (focused) reveal(true);
                  }}
                  onLayout={(event) => {
                    const { y, height } = event.nativeEvent.layout;
                    boxes.current.set(question.id, { y, height });
                  }}
                />
              ) : null}
            </View>
          );
        })}
      </ScrollView>
      {props.error ? (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" className="font-sans text-sm text-danger-foreground">
          {props.error}
        </Text>
      ) : null}
      <Button
        label={isResponding ? gt`Sending…` : gt`Continue`}
        accessibilityLabel={gt`Continue`}
        fullWidth
        tone={props.answered ? "primary" : "secondary"}
        disabled={responseDisabled || !props.answered}
        onPress={() => void props.onSubmit()}
      />
      {!props.canOperateThread ? (
        <Text className="font-sans text-xs text-foreground-tertiary">
          <T>You can answer once Perry is connected.</T>
        </Text>
      ) : null}
    </Animated.View>
  );
  return (
    <Animated.View
      className="relative"
      style={IN_FLOW ? androidBoundsStyle : undefined}
      onLayout={props.onLayout}
    >
      {bar}
      <Animated.View
        pointerEvents={props.collapsed ? "none" : "box-none"}
        className="absolute inset-x-0 bottom-0 justify-end overflow-hidden"
        style={overlayHeightStyle}
      >
        {card}
      </Animated.View>
    </Animated.View>
  );
}

/** An answer of your own, lifted from T3's QuestionAttachments.tsx (its text box, without attachments). */
function QuestionAnswerInput(props: {
  label: string;
  placeholder: string;
  disabled: boolean;
  value: string;
  onChangeText: (value: string) => void;
  onInputFocusChange?: ((focused: boolean) => void) | undefined;
  onLayout?: ((event: LayoutChangeEvent) => void) | undefined;
}) {
  const focusedRef = useRef(false);
  const onInputFocusChange = props.onInputFocusChange;
  // Unmounted inputs never emit onBlur; explicitly release keyboard ownership.
  const releaseFocus = useRef(() => {});
  releaseFocus.current = () => {
    if (focusedRef.current) onInputFocusChange?.(false);
  };
  useEffect(() => () => releaseFocus.current(), []);
  // A controlled value makes Fabric rebuild the native text on every keystroke, which discards
  // iOS's pending autocorrection. The input owns its text; the only outside write is an option
  // selection clearing the draft.
  const inputRef = useRef<TextInputInstance>(null);
  const [initialText] = useState(props.value);
  const nativeText = useRef(props.value);
  useEffect(() => {
    if (props.value !== "" || nativeText.current === "") return;
    nativeText.current = "";
    inputRef.current?.clear();
  }, [props.value]);
  return (
    <TextInput
      ref={inputRef}
      defaultValue={initialText}
      accessibilityLabel={props.label}
      editable={!props.disabled}
      maxLength={4000}
      onChangeText={(text) => {
        nativeText.current = text;
        props.onChangeText(text);
      }}
      onFocus={() => {
        focusedRef.current = true;
        onInputFocusChange?.(true);
      }}
      onBlur={() => {
        focusedRef.current = false;
        onInputFocusChange?.(false);
      }}
      placeholder={props.placeholder}
      onLayout={props.onLayout}
      className="min-h-[54px] rounded-2xl border border-input-border bg-input px-3.5 py-3 font-sans text-base text-foreground"
    />
  );
}
