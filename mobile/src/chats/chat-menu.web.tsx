/** In a browser, where the system menu isn't drawn: what it offers as the header's buttons. */
import { View } from "react-native";
import { Button } from "~/t3/components/ui/Button";
import type { ChatMenuProps } from "./chat-menu";

export function ChatMenu({ projects, movable, settled, settleable, disabled, renames, onPickProject, onRename, onSettle }: ChatMenuProps) {
  return (
    <View testID="chat-menu" className="flex-row">
      {projects?.length ? <Button label="Move" accessibilityLabel="Move to project" tone="text" size="compact" disabled={disabled || !movable} onPress={onPickProject} /> : null}
      {renames ? <Button label="Rename" tone="text" size="compact" disabled={disabled} onPress={onRename} /> : null}
      {settleable === undefined ? null : <Button label={settled ? "Unsettle" : "Settle"} tone="text" size="compact" disabled={disabled || !settleable} onPress={onSettle} />}
    </View>
  );
}
