/**
 * What New chat shows around its composer: the question, the project it starts in, where it will run when there is a
 * choice, and, until there is a first chat, three things to start with. At the top right, what waits on the owner,
 * which opens the Board.
 *
 * The question sits a third of the way down the space above the composer, at the same size with the keyboard up, and
 * moves with the keyboard frame by frame. Where it no longer fits it goes, and what it offered moves above the composer.
 */
import { Stack, useRouter } from "expo-router";
import { memo, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import { useNeedsYouBadge } from "~/board/count";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { ComposerInlineControl } from "~/t3/components/ComposerToolbar";
import { Menu } from "~/t3/components/ui/Menu";
import { readCachedChats } from "./cache";
import { useChatPages } from "./pages";
import type { ChatPicks } from "./picks";
import { NO_PROJECT, ProjectMenu } from "./project-menu";
import type { Project } from "./projects";

/** The least space kept above and below the question. */
export const QUESTION_GAP = 16;
const STARTERS = ["Plan my week", "Summarise a file", "Remind me about something"];

/**
 * The bar: Back as its chevron alone, the title beside it, and what waits on the owner. Its options stay the same object
 * while nothing in them changes: each new one is set on the navigator again.
 */
export const NewChatHeader = memo(function NewChatHeader({ chatKey, serverId, background }: { chatKey: string; serverId: string; background: string }) {
  const router = useRouter();
  const waiting = useNeedsYouBadge(chatKey, serverId);
  const options = useMemo(() => {
    const title = <Text accessibilityRole="header" maxFontSizeMultiplier={1.4} className="font-t3-bold text-lg text-foreground" style={{ paddingHorizontal: Platform.OS === "ios" ? 4 : 0 }}>New chat</Text>;
    const pill = waiting ? (
      // Back to the tabs under this, not a second set of them over it.
      <Pressable testID="waiting" accessibilityRole="button" accessibilityLabel={`${waiting} waiting for you`} accessibilityHint="Opens the Board." onPress={() => router.dismissTo("/board")}
        className={Platform.OS === "ios" ? "h-[36px] flex-row items-center gap-1.5 px-2 active:opacity-60" : "mr-3 h-[40px] flex-row items-center gap-1.5 rounded-full bg-secondary px-3.5 active:opacity-60"}>
        <SymbolView name="exclamationmark.shield" size={17} tintColorClassName="accent-warning-foreground" type="monochrome" />
        <Text maxFontSizeMultiplier={1.4} className="font-t3-semibold text-sm text-foreground">{waiting} waiting</Text>
      </Pressable>
    ) : null;
    return {
      title: "New chat",
      headerStyle: { backgroundColor: background },
      headerBackButtonDisplayMode: "minimal",
      ...(Platform.OS === "ios" ? {
        headerTitle: "",
        headerBackVisible: true,
        unstable_headerLeftItems: () => [{ type: "custom", element: title, hidesSharedBackground: true }],
        unstable_headerRightItems: () => pill ? [{ type: "custom", element: pill }] : [],
      } : { headerTitleAlign: "left", headerTitle: () => title, headerRight: () => pill }),
    } satisfies ComponentProps<typeof Stack.Screen>["options"];
  }, [background, waiting, router]);
  return <Stack.Screen options={options} />;
});

/** "on Studio Mac ›", or "Any computer ›" while Perry chooses. */
export function WhereItRuns({ chat, onOpen }: { chat: ChatPicks; onOpen: () => void }) {
  if (!chat.computers.length) return null;
  const label = chat.computer ? `on ${chat.computer.name}` : "Any computer";
  const spoken = chat.computer ? `Runs on ${chat.computer.name}` : "Runs on any computer";
  const control = <ComposerInlineControl icon="desktopcomputer" label={label} accessibilityLabel={spoken} accessibilityHint="Chooses the computer." chevronDirection="right" maxWidth={260} onPress={Platform.OS === "ios" ? undefined : onOpen} />;
  // Android's menu view doesn't open from TalkBack, and the web has none: there the settings sheet has the choice.
  if (Platform.OS !== "ios") return control;
  return (
    <Menu accessible accessibilityRole="button" accessibilityLabel={spoken}
      actions={[{ id: "any", title: "Any computer", state: chat.computer ? "off" : "on" }, ...chat.computers.map((item) => ({ id: item.id as string, title: item.name, state: chat.computer?.id === item.id ? "on" as const : "off" as const }))]}
      onPressAction={({ nativeEvent }) => void chat.pickComputer(chat.computers.find((item) => item.id === nativeEvent.event)?.id)}>
      {control}
    </Menu>
  );
}

type InProject = { serverId: string; projects: Project[]; project?: Project };

/** "No project ›", or the project's name where the question doesn't say it. */
export function WhichProject({ serverId, projects, project }: InProject) {
  const label = project ? `Project: ${project.name}` : NO_PROJECT.new;
  return (
    <ProjectMenu what="new" serverId={serverId} projects={projects} picked={project} label={label}>
      {(onPress) => <ComposerInlineControl icon="folder" label={project?.name ?? NO_PROJECT.new} accessibilityLabel={label} accessibilityHint="Chooses the project." chevronDirection="right" maxWidth={220} onPress={onPress} />}
    </ProjectMenu>
  );
}

/** A grey line of facts or choices just above the composer. */
export function ComposerLine({ children }: { children: ReactNode }) {
  return <View className="min-h-[36px] flex-row flex-wrap items-center px-[4px]">{children}</View>;
}

const ASK = { className: "text-center font-t3-medium text-foreground", style: { fontSize: 26, lineHeight: 37, letterSpacing: -0.65 }, maxFontSizeMultiplier: 1.5 } as const;

/** In a project the question names it, and the name chooses another. */
function AskInProject({ serverId, projects, project }: InProject & { project: Project }) {
  return (
    <>
      <Text accessibilityRole="header" accessibilityLabel={`What should we work on in ${project.name}?`} {...ASK}>What should we work on</Text>
      <View className="max-w-full flex-row items-center justify-center">
        <Text {...ASK} accessibilityElementsHidden importantForAccessibility="no">{"in "}</Text>
        <View className="shrink">
          <ProjectMenu what="new" serverId={serverId} projects={projects} picked={project} label={`Project: ${project.name}`}>
            {(onPress) => (
              <Pressable testID="question-project" accessibilityRole="button" accessibilityLabel={`Project: ${project.name}`} accessibilityHint="Chooses the project." onPress={onPress} hitSlop={4} className="border-b-[1.5px] border-control-border active:opacity-60">
                <Text numberOfLines={1} {...ASK} style={{ ...ASK.style, lineHeight: 33 }}>{project.name}</Text>
              </Pressable>
            )}
          </ProjectMenu>
        </View>
        <Text {...ASK} accessibilityElementsHidden importantForAccessibility="no">?</Text>
      </View>
    </>
  );
}

export function Question({ chatKey, serverId, projects, project, areaHeight, composerHeight, keyboardOffset, hidden, onStart, onHeight, children }: {
  chatKey: string;
  serverId: string;
  projects: Project[] | null;
  project?: Project;
  /** The screen's height below the bar and any notice under it. */
  areaHeight: number;
  composerHeight: SharedValue<number>;
  /** The part of the keyboard the composer already stood above. */
  keyboardOffset: number;
  /** It doesn't fit: nothing of it is there to touch or to hear. */
  hidden: boolean;
  onStart: (text: string) => void;
  onHeight: (height: number) => void;
  children?: ReactNode;
}) {
  const { height: keyboard } = useReanimatedKeyboardAnimation();
  const [height, setHeight] = useState(0);
  // With chats kept from before this isn't the first; without, Perry is asked.
  const [noneKept, setNoneKept] = useState(false);
  useEffect(() => {
    let current = true;
    void readCachedChats(serverId).then((chats) => { if (current) setNoneKept(!chats?.length); });
    return () => { current = false; };
  }, [serverId]);
  const style = useAnimatedStyle(() => {
    const space = areaHeight - composerHeight.value - Math.max(0, -keyboard.value - keyboardOffset) - height;
    // Out of the way as it stops fitting, rather than all at once.
    return { opacity: height === 0 ? 0 : Math.min(1, Math.max(0, (space - QUESTION_GAP) / QUESTION_GAP)), transform: [{ translateY: Math.max(0, space / 3) }] };
  }, [areaHeight, keyboardOffset, height]);
  return (
    <Animated.View testID="new-chat-question" pointerEvents={hidden ? "none" : "box-none"} accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      className="absolute inset-x-0 top-0 items-center px-7" style={style}
      onLayout={(event) => { const next = Math.round(event.nativeEvent.layout.height); setHeight(next); onHeight(next); }}>
      {projects && project ? <AskInProject serverId={serverId} projects={projects} project={project} /> : <Text accessibilityRole="header" {...ASK}>{"What would you like\nto get done?"}</Text>}
      {children ? <View className="mt-1 flex-row flex-wrap items-center justify-center">{children}</View> : null}
      {noneKept ? <Starters chatKey={chatKey} onStart={onStart} /> : null}
    </Animated.View>
  );
}

/** Three things to start with, while there has been no chat at all. */
function Starters({ chatKey, onStart }: { chatKey: string; onStart: (text: string) => void }) {
  const { chats, loadingFirst, error } = useChatPages(chatKey, "", undefined, true);
  if (loadingFirst || error || chats.length) return null;
  return (
    <View className="mt-4 w-full max-w-[330px] border-t border-border">
      {STARTERS.map((text) => (
        <Pressable key={text} accessibilityRole="button" onPress={() => onStart(`${text} `)} className="min-h-[44px] items-center justify-center border-b border-border active:opacity-60">
          <Text className="font-t3-medium text-sm text-foreground">{text}</Text>
        </Pressable>
      ))}
    </View>
  );
}
