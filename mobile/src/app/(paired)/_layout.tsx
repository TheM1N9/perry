/**
 * Everything behind a pairing: the backend and push for the session, the tabs, and the screens that open over
 * them. A chat opens here rather than inside the Chats tab, so the tab bar is not under its composer.
 */
import { Stack } from "expo-router";
import { useEffect } from "react";
import { BackendProvider, useConvex } from "@/client/react";
import { clearCachedChats } from "~/chats/cache";
import { clearDrafts } from "~/chats/composer";
import { outboxFor } from "~/chats/outbox";
import { usePerry } from "~/perry/provider";
import { PushProvider } from "~/push/push";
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
  // Unpairing ends the session: so do the messages being sent, the drafts and the chat list kept for offline.
  useEffect(() => () => {
    outbox.close();
    clearDrafts();
    void clearCachedChats();
  }, [outbox]);
  return null;
}

function Screens() {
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
      <Stack.Screen name="approval/[id]" options={{ headerShown: false, animation: "none" }} />
    </Stack>
  );
}
