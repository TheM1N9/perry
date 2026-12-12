/**
 * An open chat's bar: its title at the left as New chat's is, under it the project it is in and, with a choice of them,
 * the computer it runs on; at the right its menu (chat-menu.tsx). Settling it goes back to Chats, where its Undo is.
 */
import { Stack, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { Alert, Platform, useWindowDimensions, View } from "react-native";
import { errorText } from "@/lib/format";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { Toast } from "~/t3/components/ui/Toast";
import type { Id } from "@/convex/_generated/dataModel";
import { ChatMenu } from "./chat-menu";
import { canSettle } from "./pages";
import { onMove, useMoveChat, type Moved, type Project } from "./projects";
import { settleInList, useSettleChat } from "./settle";

type ChatId = Id<"conversations">;
/** What Back, the menu and the space around them take beside the title. */
const BESIDE_TITLE = 156;
/** How long Undo stays offered; a failure stays a little longer, to be read. */
const UNDO_MS = 5000;
const FAILED_MS = 8000;

export function ChatHeader({ title, line, background, menu }: { title: string; line?: string; background: string; menu: ReactElement | null }) {
  const { width } = useWindowDimensions();
  const ios = Platform.OS === "ios";
  const label = (
    <View accessible accessibilityRole="header" accessibilityLabel={[title, line].filter(Boolean).join(", ")} style={ios ? { width: width - BESIDE_TITLE, paddingHorizontal: 4 } : { flexShrink: 1 }}>
      <Text testID="chat-title" numberOfLines={1} maxFontSizeMultiplier={1.3} className="font-t3-bold text-base text-foreground">{title}</Text>
      {line ? <Text testID="chat-line" numberOfLines={1} maxFontSizeMultiplier={1.3} className="text-xs text-foreground-muted">{line}</Text> : null}
    </View>
  );
  // The same object while nothing in it changes: a new one is set on the navigator each time.
  const options = useMemo(() => ({
    title,
    headerStyle: { backgroundColor: background },
    // What New chat had in the bar goes as its screen becomes a chat: the one it made, or one a notification opens.
    ...(ios ? {
      headerTitle: "",
      headerBackVisible: true,
      unstable_headerLeftItems: () => [{ type: "custom", element: label, hidesSharedBackground: true }],
      unstable_headerRightItems: () => menu ? [{ type: "custom", element: menu }] : [],
      headerTitleAlign: undefined, headerRight: undefined,
    } : {
      headerTitleAlign: "left", headerTitle: () => label, headerRight: () => menu,
      unstable_headerLeftItems: undefined, unstable_headerRightItems: undefined,
    }),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `label` is made from these
  }), [title, line, background, menu, ios, width]);
  return <Stack.Screen options={options as ComponentProps<typeof Stack.Screen>["options"]} />;
}

/** `inList`: opened from the Chats tab, which settles it with Undo; from elsewhere it settles where it is, under a line that says so. */
export function ChatOptions({ chatKey, id, chat, busy, projects, offline, inList, onMoveTo }: {
  chatKey: string;
  id: ChatId;
  chat: { title: string; channel: string; isRunning: boolean; settledAt?: number; contact?: unknown; project?: Project };
  /** A message is on its way to it. */
  busy: boolean;
  projects: Project[] | null;
  offline: boolean;
  inList: boolean;
  onMoveTo: (project: Project | null) => void;
}) {
  const router = useRouter();
  const { settle, unsettle, undo, dismiss } = useSettleChat(chatKey);
  // The line above the chat says it settled; only a refusal needs saying here.
  useEffect(() => {
    if (!undo) return;
    if (undo.error) Alert.alert(undo.error);
    dismiss();
  }, [undo, dismiss]);
  const settled = chat.settledAt !== undefined;
  const { title } = chat;
  const running = chat.isRunning || busy;
  return (
    <ChatMenu projects={chat.channel === "web" && !chat.contact ? projects : null} project={chat.project} movable={!running}
      settled={settled} settleable={canSettle(chatKey) ? settled || !running : undefined} disabled={offline} renames={!chat.contact}
      onMove={onMoveTo}
      onPickProject={() => router.push({ pathname: "/pick-project", params: { chat: id } })}
      onRename={() => router.push({ pathname: "/rename/[id]", params: { id } })}
      onSettle={() => {
        if (settled) void unsettle({ id, title });
        else if (inList && settleInList({ id, title })) router.dismissTo("/");
        else void settle({ id, title });
      }} />
  );
}

/** Moves the open chat and says so over its composer, with Undo. */
export function useMoving(server: { key: string; serverId: string }, id: ChatId | undefined, project: Project | undefined): [(to: Project | null) => void, ReactNode] {
  const move = useMoveChat(server);
  const [said, setSaid] = useState<{ id: ChatId; message: string; back?: { project: Project | null; moved: Promise<Moved> } } | null>(null);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), !said.back ? FAILED_MS : UNDO_MS);
    return () => clearTimeout(timer);
  }, [said]);
  // One after another: an Undo never reaches Perry before what it undoes.
  const last = useRef<Promise<unknown>>(Promise.resolve());
  // Where the newest of them takes it: while they wait their turn, the chat still shows where it was.
  const going = useRef<{ id: ChatId; to: Project | null } | null>(null);
  const go = (to: Project | null, undoing?: Promise<Moved>) => {
    const from = going.current && going.current.id === id ? going.current.to : project ?? null;
    if (!id || (!undoing && to?.id === from?.id)) return;
    const mine = { id, to };
    going.current = mine;
    const moved = last.current.then(async () => move(id, to, await undoing));
    setSaid(undoing ? null : { id, message: to ? `Moved to ${to.name}` : "Taken out of the project", back: { project: from, moved: moved.catch(() => null) } });
    last.current = moved.catch((cause: unknown) => setSaid({ id, message: `Couldn't move it: ${errorText(cause)}` }))
      .then(() => { if (going.current === mine) going.current = null; });
  };
  const latest = useRef(go);
  useEffect(() => { latest.current = go; });
  useEffect(() => id ? onMove(id, (to) => latest.current(to)) : undefined, [id]);
  const back = said?.back;
  // The screen can go on to another chat (a notification): what was said is not about that one.
  return [(to) => go(to), said && said.id === id ? (
    <View key={said.message} testID="moved" className="px-4 pb-2" pointerEvents="box-none">
      {!back ? <Toast message={said.message} tone="danger" dismissMode="button" onDismiss={() => setSaid(null)} opaque />
        : <Toast message={said.message} dismissMode="swipe" onDismiss={() => setSaid(null)} opaque action={{ label: "Undo", onPress: () => go(back.project, back.moved) }} />}
    </View>
  ) : null];
}
