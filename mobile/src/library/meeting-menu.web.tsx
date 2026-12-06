/** In a browser, where the system menu isn't drawn: Rename and Delete as the header's two buttons. */
import { View } from "react-native";
import { Button } from "~/t3/components/ui/Button";

export function MeetingMenu({ disabled, onRename, onDelete }: { disabled: boolean; onRename: () => void; onDelete: () => void }) {
  return (
    <View testID="meeting-menu" className="flex-row gap-1">
      <Button label="Rename" tone="text" size="compact" disabled={disabled} onPress={onRename} />
      <Button label="Delete" tone="text" size="compact" disabled={disabled} onPress={onDelete} />
    </View>
  );
}
