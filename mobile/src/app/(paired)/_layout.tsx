/**
 * Everything behind a pairing: the backend and push for the session, the tabs, and the screens that open over
 * them. A chat, a piece of the Board's work, a meeting and Settings open here rather than inside their tabs, so the
 * tab bar is not under a composer or the meeting's Ask field; a task's question or a change to Brain opens as a sheet.
 * A pairing link opened meanwhile is asked about here (src/perry/pair-link-sheet.tsx).
 */
import { Stack } from "expo-router";
import { Platform } from "react-native";
import { useEffect } from "react";
import { BackendProvider, useConvex } from "@/client/react";
import { clearCachedBoard } from "~/board/cache";
import { clearCachedChats } from "~/chats/cache";
import { ChatLiveActivity } from "~/chats/live-activity-watch";
import { endChatActivity } from "~/chats/live-activity";
import { clearKeptLibrary } from "~/library/cache";
import { clearFiles } from "~/library/files";
import { closeMedia } from "~/media/media";
import { MediaViewerHost } from "~/media/viewer";
import { clearDrafts } from "~/chats/drafts";
import { outboxFor } from "~/chats/outbox";
import { clearPicks } from "~/chats/picks";
import { clearKeptMessages, useKeepMessages } from "~/chats/kept-messages";
import { clearProjects } from "~/chats/projects";
import { setSwitching } from "~/perry/pair-link";
import { PairLinkWhilePaired } from "~/perry/pair-link-sheet";
import { clearPlace, Place } from "~/perry/place";
import { usePerry } from "~/perry/provider";
import { forgetKeptRetention } from "~/settings/chats";
import { clearExports } from "~/settings/export";
import { clearPictureCaches } from "~/ui/picture";
import { clearCachedTodos } from "~/todos/cache";
import { TodoNotices } from "~/todos/undo";
import { PushProvider } from "~/push/push";
import { NotifyPrimer } from "~/push/primer";
import { PhoneWatch } from "~/phone/watch";
import { ShareInbox } from "~/share/inbox";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { font, useColors } from "~/theme";
import { useGlassHeader } from "~/ui/header";
import { forgetUpdates, useAppUpdates } from "~/updates/app-update";
import { PerryUpdateWatch } from "~/updates/perry";
import { clearNote } from "~/updates/perry-note";
import { WentBackNotice } from "~/updates/went-back";

// A chat opened straight from a link or a notification still has the tabs under it to go back to.
export const unstable_settings = { initialRouteName: "(tabs)" };

export default function PairedLayout() {
  const { session } = usePerry();
  // Unpairing renders once more before the pairing screen takes over (under "Pairing…" when switching to another Perry).
  if (!session) return null;
  return (
    <BackendProvider client={session.client}>
      <PushProvider>
        <Switched />
        <NotifyPrimer />
        <Outbox />
        <ChatLiveActivity />
        <ShareInbox />
        <PhoneWatch />
        <AppUpdates />
        <PairLinkWhilePaired />
        <TodoNotices key={session.server.key}><Screens /></TodoNotices>
        <Place key={`${session.server.serverId}\n${session.server.key}`} serverId={session.server.serverId} />
        <WentBackNotice />
        <MediaViewerHost />
        <PerryUpdateWatch key={session.server.serverId} />
      </PushProvider>
    </BackendProvider>
  );
}

/**
 * A switch to another Perry ends once its tabs are up: "Pairing…" (app/_layout.tsx) goes two frames after they mount,
 * when they have been drawn, so no empty frame shows under it.
 */
function Switched() {
  useEffect(() => {
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setSwitching(false)); });
    return () => cancelAnimationFrame(frame);
  }, []);
  return null;
}

/** The app's own updates, looked for while it is paired. */
function AppUpdates() {
  useAppUpdates();
  return null;
}

/** The messages on their way to Perry, for as long as the pairing lasts. */
function Outbox() {
  const client = useConvex();
  const server = usePerry().session!.server;
  const outbox = outboxFor(server, client);
  // The session swaps its client when the phone moves to another of the server's addresses: messages on their way go on over it.
  useEffect(() => outbox.attach(client), [outbox, client]);
  useKeepMessages(server);
  // Unpairing ends the session: so do the messages being sent, the drafts, a new chat's picks, the projects' names, where the app was, the chat list, the messages kept, Board, to-dos and Library kept
  // for offline, the running reply on the lock screen, the Library's downloads, the pictures kept on disk, where the app's updates come from, and that Perry was updating.
  useEffect(() => () => {
    outbox.close();
    void endChatActivity();
    clearDrafts();
    clearPicks();
    clearProjects();
    clearPlace();
    void clearCachedChats();
    clearKeptMessages();
    clearCachedBoard();
    clearCachedTodos();
    clearKeptLibrary();
    clearFiles();
    closeMedia();
    clearExports();
    forgetKeptRetention();
    forgetUpdates();
    clearNote();
    clearPictureCaches();
  }, [outbox]);
  return null;
}

function Screens() {
  const theme = useUniwindTheme();
  const colors = useColors();
  // The Board's, the Library's and Settings' pages: T3's clear bar, Back as its chevron alone (~/ui/header.tsx).
  const glass = useGlassHeader();
  // Perry's own sheets (~/ui/sheet.tsx), as tall as what they hold; Android's form sheets can't keep a field above the keyboard.
  const sheet = Platform.OS === "android" ? { presentation: "modal", headerShown: false } as const
    : { presentation: "formSheet", sheetAllowedDetents: "fitToContents", sheetGrabberVisible: false, sheetCornerRadius: 34, headerShown: false,
      contentStyle: { backgroundColor: theme["--color-sheet-solid"] } } as const;
  return (
    <Stack screenOptions={{
      headerStyle: { backgroundColor: colors.background },
      headerTitleStyle: { fontFamily: font("semibold").fontFamily, color: colors.foreground },
      headerTintColor: colors.primary,
      headerShadowVisible: false,
      contentStyle: { backgroundColor: colors.background },
    }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      {/* New chat as the app opens on it is simply there (src/perry/place.tsx); any other chat slides in. */}
      <Stack.Screen name="chat/[id]" options={({ route }) => ({ headerBackTitle: "Back", headerBackButtonDisplayMode: "minimal", ...((route.params as { opening?: string } | undefined)?.opening ? { animation: "none" as const } : {}) })} />
      {/* A chat's model, thinking, access and computer; its name; a project; and the projects to choose from. */}
      <Stack.Screen name="chat-settings" options={sheet} />
      <Stack.Screen name="rename/[id]" options={sheet} />
      <Stack.Screen name="project/[id]" options={sheet} />
      <Stack.Screen name="pick-project" options={sheet} />
      <Stack.Screen name="work/[id]" options={{ ...glass, title: "" }} />
      {/* A task's question or a change to Brain, over the Board: a sheet with a grabber on iPhone, at 60% first, and a
          modal on Android, whose form sheets can't keep an answer box above the keyboard (T3 presents those full screen). */}
      <Stack.Screen name="ask/[id]" options={Platform.OS === "android" ? { presentation: "modal", headerShown: false }
        : { presentation: "formSheet", sheetAllowedDetents: "fitToContents", sheetGrabberVisible: true, sheetCornerRadius: 24, headerShown: false,
          // The sheet's own colour under its bottom inset too, so no band shows below the form.
          contentStyle: { backgroundColor: theme["--color-sheet-solid"] } }} />
      {/* A to-do's sheet, over the To-dos tab: the same, but at 75% first, since its choices scroll rather than fit. */}
      <Stack.Screen name="todo/[id]" options={Platform.OS === "android" ? { presentation: "modal", headerShown: false }
        : { presentation: "formSheet", sheetAllowedDetents: [0.75, 1], sheetGrabberVisible: true, sheetCornerRadius: 24, headerShown: false,
          contentStyle: { backgroundColor: theme["--color-sheet-solid"] } }} />
      {/* A Library file and a meeting's notes and transcript, over the Library tab. */}
      <Stack.Screen name="search" options={{ ...glass, title: "Search" }} />
      <Stack.Screen name="file/[id]" options={{ ...glass, title: "" }} />
      <Stack.Screen name="meeting/record" options={{ ...glass, title: "Record a meeting" }} />
      <Stack.Screen name="meeting/[id]/index" options={{ ...glass, title: "" }} />
      <Stack.Screen name="meeting/[id]/transcript" options={{ ...glass, title: "Transcript" }} />
      <Stack.Screen name="meeting/[id]/follow-up" options={{ ...glass, title: "Follow-up" }} />
      {/* Who a voice in the transcript is. */}
      <Stack.Screen name="meeting/[id]/speaker" options={sheet} />
      {/* Settings, from the gear on Chats, and its pages. */}
      <Stack.Screen name="settings/index" options={{ ...glass, title: "Settings" }} />
      <Stack.Screen name="settings/phone" options={{ ...glass, title: "Phone access" }} />
      <Stack.Screen name="settings/notifications" options={{ ...glass, title: "Notifications" }} />
      <Stack.Screen name="settings/chats" options={{ ...glass, title: "Chats" }} />
      <Stack.Screen name="settings/connection" options={{ ...glass, title: "Connection" }} />
      <Stack.Screen name="settings/knowledge" options={{ ...glass, title: "What Perry knows about you" }} />
      <Stack.Screen name="settings/computer" options={{ ...glass, title: "On your computer" }} />
      <Stack.Screen name="settings/about" options={{ ...glass, title: "About" }} />
      {/* Offered once, after a pairing, before the phone is asked for notifications (~/push/primer.tsx). */}
      <Stack.Screen name="notify" options={{ headerShown: false, contentStyle: { backgroundColor: "#f6f3ec" } }} />
      <Stack.Screen name="approval/[id]" options={{ headerShown: false, animation: "none" }} />
      <Stack.Screen name="needs-you" options={{ headerShown: false, animation: "none" }} />
    </Stack>
  );
}
