/** An open chat's menu on Android. The projects are a page of their own (app/(paired)/pick-project.tsx). */
import { OptionsSheet } from "~/ui/options-sheet";
import type { ChatMenuProps } from "./chat-menu";

export function ChatMenu({ projects, movable, settled, settleable, disabled, renames, onPickProject, onRename, onSettle }: ChatMenuProps) {
  return (
    <OptionsSheet label="Chat options" testID="chat-menu" options={[
      ...(projects?.length ? [{ label: "Move to project", icon: "folder" as const, disabled: disabled || !movable, onPress: onPickProject }] : []),
      ...(renames ? [{ label: "Rename", icon: "pencil" as const, disabled, onPress: onRename }] : []),
      ...(settleable === undefined ? [] : [{ label: settled ? "Unsettle" : "Settle", icon: settled ? "arrow.uturn.backward" as const : "archivebox" as const, disabled: disabled || !settleable, onPress: onSettle }]),
    ]} />
  );
}
