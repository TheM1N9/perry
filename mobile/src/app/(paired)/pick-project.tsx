/**
 * The projects to choose from, where the phone has no menu for them (Android and the web): whose chats to show, where a
 * new chat starts, or where an open chat (`chat`) moves to.
 */
import { router, useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { NO_PROJECT, openNewProject } from "~/chats/project-menu";
import { chooseProject, moveOpenChat, useNewChatProject, useProjects, useShownProject, type For, type Project } from "~/chats/projects";
import { usePerry } from "~/perry/provider";
import { SymbolView, type AppSymbolName } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { ListSection } from "~/t3/components/ui/ListSection";
import { RowPressable } from "~/t3/components/ui/RowPressable";
import { Sheet } from "~/ui/sheet";

export { ScreenError as ErrorBoundary } from "~/ui";

export default function PickProject() {
  const { what = "shown", chat } = useLocalSearchParams<{ what?: For; chat?: string }>();
  const server = usePerry().session!.server;
  const projects = useProjects(server) ?? [];
  const shown = useShownProject(server.serverId, projects);
  const next = useNewChatProject(server.serverId, projects);
  const inChat = useOptionalQuery(api.dashboard.getChat, chat ? { key: server.key, id: chat as Id<"conversations"> } : "skip").value?.project;
  const picked = chat ? inChat?.id : what === "new" ? next?.id : shown?.id;
  const choose = (project: Project | null) => {
    router.back();
    if (chat) moveOpenChat(chat, project);
    else chooseProject(server.serverId, what, project?.id);
  };
  return (
    <Sheet title={chat ? "Move to" : "Projects"} testID="pick-project">
      <ListSection>
        {chat ? null : <Row icon={what === "new" ? "circle" : "books.vertical"} label={NO_PROJECT[what]} on={!picked} onPress={() => choose(null)} />}
        {projects.map((project) => <Row key={project.id} icon="folder" label={project.name} on={project.id === picked} onPress={() => choose(project)} />)}
      </ListSection>
      {chat && !picked ? null : (
        <ListSection>
          {chat ? <Row icon="xmark" label="Take out of project" onPress={() => choose(null)} />
            : <Row icon="folder.badge.plus" label="New project" onPress={() => { router.back(); openNewProject(what); }} />}
        </ListSection>
      )}
    </Sheet>
  );
}

/** `on` unset: something to do, not one of the choices. */
function Row({ icon, label, on, onPress }: { icon: AppSymbolName; label: string; on?: boolean; onPress: () => void }) {
  return (
    <RowPressable accessibilityRole={on === undefined ? "button" : "radio"} accessibilityLabel={label} accessibilityState={on === undefined ? {} : { checked: on }} onPress={onPress} className="bg-grouped-card">
      <View className="min-h-[48px] flex-row items-center gap-3 px-[14px] py-[7px]">
        <SymbolView name={icon} size={18} tintColorClassName="accent-icon-muted" type="monochrome" />
        <Text className="min-w-0 flex-1 text-base text-foreground">{label}</Text>
        {on ? <SymbolView name="checkmark" size={16} tintColorClassName="accent-primary-text" type="monochrome" weight="semibold" /> : null}
      </View>
    </RowPressable>
  );
}
