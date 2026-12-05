import { NativeTabs } from "expo-router/native-tabs";
import { useNeedsYouBadge } from "~/board/count";
import { useUnseenBadge } from "~/chats/badge";
import { LIBRARY_TAB } from "~/library/tab";
import { usePerry } from "~/perry/provider";
import { useTodosBadge } from "~/todos/badge";
import { useColors } from "~/theme";

export default function TabsLayout() {
  const { session } = usePerry();
  // Unpairing renders once more before the pairing screen takes over.
  if (!session) return null;
  return <Tabs chatKey={session.server.key} serverId={session.server.serverId} />;
}

function Tabs({ chatKey, serverId }: { chatKey: string; serverId: string }) {
  const colors = useColors();
  const unseen = useUnseenBadge(chatKey);
  const needs = useNeedsYouBadge(chatKey, serverId);
  const todos = useTodosBadge(chatKey, serverId);
  return (
    <NativeTabs tintColor={colors.primary} backgroundColor={colors.background} badgeBackgroundColor={colors.destructive} indicatorColor={colors.brandSoft}>
      <NativeTabs.Trigger name="(chats)">
        <NativeTabs.Trigger.Icon sf="bubble.left.and.bubble.right" md="chat" />
        <NativeTabs.Trigger.Label>Chats</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Badge hidden={!unseen}>{unseen}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="board">
        <NativeTabs.Trigger.Icon sf="checklist" md="checklist" />
        <NativeTabs.Trigger.Label>Board</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Badge hidden={!needs}>{needs}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="todos">
        <NativeTabs.Trigger.Icon sf="checkmark.circle" md="task_alt" />
        <NativeTabs.Trigger.Label>To-dos</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Badge hidden={!todos}>{todos}</NativeTabs.Trigger.Badge>
      </NativeTabs.Trigger>
      {/* Android's tab bar holds five: the Library comes to Android when the tabs are four (PR8). */}
      <NativeTabs.Trigger name="library" hidden={!LIBRARY_TAB}>
        <NativeTabs.Trigger.Icon sf="books.vertical" md="folder_open" />
        <NativeTabs.Trigger.Label>Library</NativeTabs.Trigger.Label>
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
