/** In a browser, where the system menu isn't drawn: Rename and Delete as the header's two buttons. */
import { View } from "react-native";
import { Button } from "~/t3/components/ui/Button";

export function MeetingMenu({ disabled, onRename, onFollowUp, onDelete }: { disabled: boolean; onRename: () => void; onFollowUp?: () => void; onDelete: () => void }) {
  return (
    <View testID="meeting-menu" className="flex-row gap-1">
      <Button label="Rename" tone="text" size="compact" disabled={disabled} onPress={onRename} />
      {onFollowUp ? <Button label="Follow-up" tone="text" size="compact" disabled={disabled} onPress={onFollowUp} /> : null}
      <Button label="Delete" tone="text" size="compact" disabled={disabled} onPress={onDelete} />
    </View>
  );
}
