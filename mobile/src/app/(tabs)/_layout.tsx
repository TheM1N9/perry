import { NativeTabs } from "expo-router/native-tabs";
import { BackendProvider } from "@/client/react";
import { useUnseenBadge } from "~/chats/badge";
import { usePerry } from "~/perry/provider";
import { PushProvider } from "~/push/push";
import { useColors } from "~/theme";

export default function TabsLayout() {
  const { session } = usePerry();
  // Unpairing renders once more before the pairing screen takes over.
  if (!session) return null;
  return (
    <BackendProvider client={session.client}>
      <PushProvider>
        <Tabs chatKey={session.server.key} />
      </PushProvider>
    </BackendProvider>
  );
}

function Tabs({ chatKey }: { chatKey: string }) {
  const colors = useColors();
  const unseen = useUnseenBadge(chatKey);
  return (
    <NativeTabs tintColor={colors.primary} backgroundColor={colors.background} badgeBackgroundColor={colors.destructive} indicatorColor={colors.brandSoft}>
      <NativeTabs.Trigger name="(chats)">
        <NativeTabs.Trigger.Icon sf="bubble.left.and.bubble.right" md="chat" />
        <NativeTabs.Trigger.Label>Chats</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Badge hidden={!unseen}>{unseen}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="needs-you">
        <NativeTabs.Trigger.Icon sf="bell" md="notifications" />
        <NativeTabs.Trigger.Label>Needs you</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="dashboard">
        <NativeTabs.Trigger.Icon sf="square.grid.2x2" md="dashboard" />
        <NativeTabs.Trigger.Label>Dashboard</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings">
        <NativeTabs.Trigger.Icon sf="gearshape" md="settings" />
        <NativeTabs.Trigger.Label>Settings</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
