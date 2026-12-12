/**
 * A list of projects to choose from: whose chats the Chats tab shows, or where a new chat starts, ending in New project.
 * iPhone's own menu. Android's menu view doesn't open from TalkBack, and the web has none: there it opens as a sheet
 * (app/(paired)/pick-project.tsx).
 */
import type { MenuAction } from "@react-native-menu/menu";
import { router } from "expo-router";
import type { ReactElement } from "react";
import { Platform, Pressable } from "react-native";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { Menu } from "~/t3/components/ui/Menu";
import { chooseProject, type For, type Project } from "./projects";

export const NO_PROJECT: Record<For, string> = { shown: "All projects", new: "No project" };
export const openNewProject = (what: For) => router.push({ pathname: "/project/[id]", params: { id: "new", what } });

const row = (project: Project, picked: string | undefined): MenuAction => ({ id: project.id, title: project.name, image: "folder", state: project.id === picked ? "on" : "off" });

export function ProjectMenu({ what, serverId, projects, picked, label, children }: {
  what: For;
  serverId: string;
  projects: Project[];
  picked?: Project;
  /** What VoiceOver and TalkBack call the button. */
  label: string;
  /** The button, given what a press does where there is no menu. */
  children: (onPress: (() => void) | undefined) => ReactElement;
}) {
  if (Platform.OS !== "ios") return children(() => router.push({ pathname: "/pick-project", params: { what } }));
  return (
    <Menu accessible accessibilityRole="button" accessibilityLabel={label}
      actions={[
        { id: "none", title: NO_PROJECT[what], image: what === "shown" ? "books.vertical" : "circle", state: picked ? "off" : "on" },
        ...projects.map((project) => row(project, picked?.id)),
        { id: "more", title: "", displayInline: true, subactions: [{ id: "make", title: "New project", image: "folder.badge.plus" }] },
      ]}
      onPressAction={({ nativeEvent: { event } }) => {
        if (event === "make") openNewProject(what);
        else chooseProject(serverId, what, projects.find((project) => project.id === event)?.id);
      }}>
      {children(undefined)}
    </Menu>
  );
}

/** A small round-ended button over the chats: the project shown, and its Instructions. */
export function Pill({ label, spoken, hint, menu, on, onPress, testID }: { label: string; spoken?: string; hint?: string; menu?: boolean; on: boolean; onPress?: () => void; testID?: string }) {
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={spoken ?? label} accessibilityHint={hint} onPress={onPress} hitSlop={{ top: 6, bottom: 6 }}
      className="min-h-[32px] max-w-[220px] shrink flex-row items-center gap-[5px] rounded-full bg-control px-3 py-1 active:opacity-60">
      <Text textRole="footnote" numberOfLines={1} className={on ? "shrink font-t3-medium text-foreground" : "shrink font-t3-medium text-foreground-muted"}>{label}</Text>
      {menu ? <SymbolView name="chevron.down" size={10} tintColorClassName={on ? "accent-icon" : "accent-icon-muted"} type="monochrome" /> : null}
    </Pressable>
  );
}
