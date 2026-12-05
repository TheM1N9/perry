/**
 * Everything behind a pairing: the backend and push for the session, the tabs, and the screens that open over
 * them. A chat and a piece of the Board's work open here rather than inside their tabs, so the tab bar is not under
 * a composer; a task's question or a change to Brain opens as a sheet.
 */
import { Stack } from "expo-router";
import { Platform } from "react-native";
import { useEffect } from "react";
import { BackendProvider, useConvex } from "@/client/react";
import { clearCachedBoard } from "~/board/cache";
import { clearCachedChats } from "~/chats/cache";
import { clearDrafts } from "~/chats/composer";
import { outboxFor } from "~/chats/outbox";
import { usePerry } from "~/perry/provider";
import { clearCachedTodos } from "~/todos/cache";
import { PushProvider } from "~/push/push";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";
import { font, useColors } from "~/theme";

// A chat opened straight from a link or a notification still has the tabs under it to go back to.
export const unstable_settings = { initialRouteName: "(tabs)" };

export default function PairedLayout() {
  const { session } = usePerry();
  // Unpairing renders once more before the pairing screen takes over.
  if (!session) return null;
  return (
    <BackendProvider client={session.client}>
      <PushProvider>
        <Outbox />
        <Screens />
      </PushProvider>
    </BackendProvider>
  );
}

/** The messages on their way to Perry, for as long as the pairing lasts. */
function Outbox() {
  const client = useConvex();
  const server = usePerry().session!.server;
  const outbox = outboxFor(server, client);
  // The session swaps its client when the phone moves to another of the server's addresses: messages on their way go on over it.
  useEffect(() => outbox.attach(client), [outbox, client]);
  // Unpairing ends the session: so do the messages being sent, the drafts, and the chat list, Board and to-dos kept for offline.
  useEffect(() => () => {
    outbox.close();
    clearDrafts();
    void clearCachedChats();
    clearCachedBoard();
    clearCachedTodos();
  }, [outbox]);
  return null;
}

function Screens() {
  const theme = useUniwindTheme();
  const colors = useColors();
  return (
    <Stack screenOptions={{
      headerStyle: { backgroundColor: colors.background },
      headerTitleStyle: { fontFamily: font("semibold").fontFamily, color: colors.foreground },
      headerTintColor: colors.primary,
      headerShadowVisible: false,
      contentStyle: { backgroundColor: colors.background },
    }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="chat/[id]" options={{ headerBackTitle: "Chats" }} />
      <Stack.Screen name="work/[id]" options={{ headerBackTitle: "Board", title: "" }} />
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
      <Stack.Screen name="approval/[id]" options={{ headerShown: false, animation: "none" }} />
      <Stack.Screen name="needs-you" options={{ headerShown: false, animation: "none" }} />
    </Stack>
  );
}
