/**
 * An open chat's menu, in iPhone's own (T3's Menu): move it to a project, rename it, settle it. Android's menu view
 * doesn't open from TalkBack, so `chat-menu.android.tsx` is a sheet; `chat-menu.web.tsx` is the browser's.
 */
import type { MenuAction } from "@react-native-menu/menu";
import { Pressable } from "react-native";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { Menu } from "~/t3/components/ui/Menu";
import type { Project } from "./projects";

export type ChatMenuProps = {
  /** Null where the chat can't be in a project; `move` is off while it replies. */
  projects: Project[] | null;
  project?: { id: string };
  movable: boolean;
  settled: boolean;
  /** Unset where the paired Perry has no settling. */
  settleable?: boolean;
  /** Without Perry nothing in it can be done. */
  disabled: boolean;
  renames: boolean;
  onMove: (project: Project | null) => void;
  /** Where the projects don't fit in the menu. */
  onPickProject: () => void;
  onRename: () => void;
  onSettle: () => void;
};

/** Under a line of its own. */
const apart = (id: string, action: MenuAction): MenuAction => ({ id, title: "", displayInline: true, subactions: [action] });
const off = (is: boolean) => is ? { attributes: { disabled: true } } : {};

export function ChatMenu({ projects, project, movable, settled, settleable, disabled, renames, onMove, onRename, onSettle }: ChatMenuProps) {
  return (
    <Menu accessible accessibilityRole="button" accessibilityLabel="Chat options"
      actions={[
        ...(projects?.length ? [{
          id: "move", title: "Move to project", image: "folder", ...off(disabled || !movable),
          ...(!disabled && movable ? { subactions: [
            ...projects.map((item) => ({ id: `to:${item.id}`, title: item.name, image: "folder", state: item.id === project?.id ? "on" as const : "off" as const })),
            ...(project ? [apart("out", { id: "to:", title: "Take out of project", image: "xmark" })] : []),
          ] } : {}),
        }] : []),
        ...(renames ? [{ id: "rename", title: "Rename", image: "pencil", ...off(disabled) }] : []),
        ...(settleable === undefined ? [] : [apart("end", { id: "settle", title: settled ? "Unsettle" : "Settle", image: settled ? "arrow.uturn.backward" : "archivebox", ...off(disabled || !settleable) })]),
      ]}
      onPressAction={({ nativeEvent: { event } }) => {
        if (event === "rename") onRename();
        else if (event === "settle") onSettle();
        else if (event === "to:") onMove(null);
        else {
          // One deleted while the menu was open is nowhere to move to.
          const to = projects?.find((item) => `to:${item.id}` === event);
          if (to) onMove(to);
        }
      }}>
      <Pressable testID="chat-menu" accessibilityRole="button" accessibilityLabel="Chat options" hitSlop={4} className="size-[36px] items-center justify-center">
        <SymbolView name="ellipsis" size={20} tintColorClassName="accent-icon" type="monochrome" />
      </Pressable>
    </Menu>
  );
}
