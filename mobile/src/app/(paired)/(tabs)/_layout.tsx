/**
 * The four tabs, icon only as T3 Code's are, each keeping its name for VoiceOver and TalkBack. With Liquid Glass
 * (iOS 26), T3's own floating tab bar stands in for the system one, with the round New chat button beside it
 * (src/t3/features/layout/workspace/WorkspaceTabDock); before it, and on Android, the system tab bar shows, and New
 * chat stays in the Chats header or floats over the list. The web keeps the words: it has no icons.
 */
import { useNavigationContainerRef, useRootNavigationState, useRouter, useSegments } from "expo-router";
import { TabActions } from "expo-router/react-navigation";
import { NativeTabs } from "expo-router/native-tabs";
import { Platform, View } from "react-native";
import { useNeedsYouBadge } from "~/board/count";
import { useUnseenBadge } from "~/chats/badge";
import { openNewChat } from "~/chats/picks";
import { shownProjectId } from "~/chats/projects";
import { usePerry } from "~/perry/provider";
import { WorkspaceTabDock } from "~/t3/features/layout/workspace/WorkspaceTabDock";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "~/t3/native/native-glass";
import { useTodosBadge } from "~/todos/badge";
import { useColors } from "~/theme";
import { haptic } from "~/ui/haptic";

/** Each tab's route, what it is called, its symbols and where it opens. */
const TABS = [
  { id: "(chats)", label: "Chats", icon: "text.bubble", selectedIcon: "text.bubble.fill", md: "chat", path: "/" },
  { id: "board", label: "Board", icon: "checklist", md: "checklist", path: "/board" },
  { id: "todos", label: "To-dos", icon: "checkmark.circle", md: "task_alt", path: "/todos" },
  { id: "library", label: "Library", icon: "books.vertical", md: "folder_open", path: "/library" },
] as const;

/** The tab navigator's key in the app's navigation state, to switch tabs as the system bar does. */
function tabsKey(state: { routes?: readonly { name: string; state?: unknown }[] } | undefined): string | undefined {
  for (const route of state?.routes ?? []) {
    const child = route.state as { key?: string; routes?: readonly { name: string; state?: unknown }[] } | undefined;
    if (route.name === "(tabs)" && child?.key) return child.key;
    const found = tabsKey(child);
    if (found) return found;
  }
  return undefined;
}

/** The words stay on the web, whose tab bar shows nothing else, and on Android, where four bare icons (two of them ticks) don't say which tab is which. */
const LABEL_HIDDEN = Platform.OS === "ios";

export default function TabsLayout() {
  const { session } = usePerry();
  // Unpairing renders once more before the pairing screen takes over.
  if (!session) return null;
  return <Tabs chatKey={session.server.key} serverId={session.server.serverId} />;
}

function Tabs({ chatKey, serverId }: { chatKey: string; serverId: string }) {
  const colors = useColors();
  const badges: Record<string, string | undefined> = {
    "(chats)": useUnseenBadge(chatKey),
    board: useNeedsYouBadge(chatKey, serverId),
    todos: useTodosBadge(chatKey, serverId),
  };
  const tabs = (
    <NativeTabs hidden={NATIVE_LIQUID_GLASS_SUPPORTED} tintColor={colors.primary} backgroundColor={colors.background} badgeBackgroundColor={colors.destructive} indicatorColor={colors.brandSoft}>
      {TABS.map((tab) => (
        <NativeTabs.Trigger key={tab.id} name={tab.id}>
          <NativeTabs.Trigger.Icon sf={tab.icon} md={tab.md} />
          <NativeTabs.Trigger.Label hidden={LABEL_HIDDEN}>{tab.label}</NativeTabs.Trigger.Label>
          {tab.id in badges ? <NativeTabs.Trigger.Badge hidden={!badges[tab.id]}>{badges[tab.id]}</NativeTabs.Trigger.Badge> : null}
        </NativeTabs.Trigger>
      ))}
    </NativeTabs>
  );
  if (!NATIVE_LIQUID_GLASS_SUPPORTED) return tabs;
  return (
    <View style={{ flex: 1 }}>
      {tabs}
      <TabDock badges={badges} badgeColor={colors.destructive} serverId={serverId} />
    </View>
  );
}

/** T3's floating tabs and New chat, over the tabs (iOS 26). A chat opened from any tab covers them. */
function TabDock({ badges, badgeColor, serverId }: { badges: Record<string, string | undefined>; badgeColor: string; serverId: string }) {
  const router = useRouter();
  const navigation = useNavigationContainerRef();
  const target = tabsKey(useRootNavigationState() as Parameters<typeof tabsKey>[0]);
  const segments = useSegments() as string[];
  const selected = TABS.find((tab) => segments.includes(tab.id))?.id ?? "(chats)";
  return (
    <WorkspaceTabDock
      tabs={TABS.map((tab) => ({ id: tab.id, label: tab.label, icon: tab.icon, ...("selectedIcon" in tab ? { selectedIcon: tab.selectedIcon } : {}), ...(badges[tab.id] ? { badge: badges[tab.id] } : {}) }))}
      selectedTab={selected}
      badgeColor={badgeColor}
      // A jump to the tab keeps the screens open in it (Settled over Chats), as the system tab bar does; an address
      // would open the tab's first screen.
      onSelectTab={(id) => {
        const tab = TABS.find((candidate) => candidate.id === id);
        if (!tab) return;
        if (id !== selected) haptic.select();
        if (target) navigation.dispatch({ ...TabActions.jumpTo(tab.id), target });
        else router.navigate(tab.path);
      }}
      compose={{ label: "New chat", disabled: false, onPress: () => {
        haptic.light();
        // From a project's chats, in that project.
        openNewChat(serverId, selected === "(chats)" ? shownProjectId(serverId) : undefined);
        router.push("/chat/new");
      } }}
    />
  );
}
