/** A meeting's header menu on Android. */
import { OptionsSheet } from "~/ui/options-sheet";

export function MeetingMenu({ disabled, onRename, onDelete }: { disabled: boolean; onRename: () => void; onDelete: () => void }) {
  return <OptionsSheet label="Meeting options" disabled={disabled} options={[{ label: "Rename", icon: "pencil", disabled, onPress: onRename }, { label: "Delete", icon: "trash", tone: "danger", disabled, onPress: onDelete }]} />;
}
