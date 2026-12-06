/**
 * An open chat's menu, in the system's own (T3's Menu): move it to a project, rename it, settle it. iPhone lists the
 * projects inside the menu; Android opens them as a sheet (app/(paired)/pick-project.tsx), as the other lists of
 * projects there do. `chat-menu.web.tsx` is the browser's.
 */
import type { MenuAction } from "@react-native-menu/menu";
import { Platform, Pressable } from "react-native";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { Menu } from "~/t3/components/ui/Menu";
import type { Project } from "./projects";

export type ChatMenuProps = {
  /** Null where the chat can't be in a project; `move` is off while it replies. */
  projects: Project[] | null;
  project?: { id: string };
  movable: boolean;
  settled: boolean;
  settleable: boolean;
  /** Without Perry nothing in it can be done. */
  disabled: boolean;
  renames: boolean;
  onMove: (project: Project | null) => void;
  /** Where the projects don't fit in the menu. */
  onPickProject: () => void;
  onRename: () => void;
  onSettle: () => void;
};

/** Under a line of its own on iPhone; Android's menu has no lines. */
const apart = (id: string, action: MenuAction): MenuAction => Platform.OS === "ios" ? { id, title: "", displayInline: true, subactions: [action] } : action;
const off = (is: boolean) => is ? { attributes: { disabled: true } } : {};

export function ChatMenu({ projects, project, movable, settled, settleable, disabled, renames, onMove, onPickProject, onRename, onSettle }: ChatMenuProps) {
  const ios = Platform.OS === "ios";
  return (
    <Menu accessible accessibilityRole="button" accessibilityLabel="Chat options"
      actions={[
        ...(projects?.length ? [{
          id: "move", title: "Move to project", image: "folder", ...off(disabled || !movable),
          ...(ios && !disabled && movable ? { subactions: [
            ...projects.map((item) => ({ id: `to:${item.id}`, title: item.name, image: "folder", state: item.id === project?.id ? "on" as const : "off" as const })),
            ...(project ? [apart("out", { id: "to:", title: "Take out of project", image: "xmark" })] : []),
          ] } : {}),
        }] : []),
        ...(renames ? [{ id: "rename", title: "Rename", image: "pencil", ...off(disabled) }] : []),
        apart("end", { id: "settle", title: settled ? "Unsettle" : "Settle", image: settled ? "arrow.uturn.backward" : "archivebox", ...off(disabled || !settleable) }),
      ]}
      onPressAction={({ nativeEvent: { event } }) => {
        if (event === "move") onPickProject();
        else if (event === "rename") onRename();
        else if (event === "settle") onSettle();
        else if (event.startsWith("to:")) onMove(projects?.find((item) => `to:${item.id}` === event) ?? null);
      }}>
      <Pressable testID="chat-menu" accessibilityRole="button" accessibilityLabel="Chat options" hitSlop={4} className={ios ? "size-[36px] items-center justify-center" : "size-[44px] items-center justify-center"}>
        <SymbolView name="ellipsis" size={20} tintColorClassName="accent-icon" type="monochrome" />
      </Pressable>
    </Menu>
  );
}
