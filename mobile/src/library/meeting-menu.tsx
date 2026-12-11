/**
 * A meeting's header menu, as the desktop's Meeting options (components/dashboard/screens/meetings.tsx): Rename and
 * Delete, in iPhone's own menu (T3's Menu). `meeting-menu.android.tsx` is Android's, `meeting-menu.web.tsx` the browser's.
 */
import { Pressable } from "react-native";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { Menu } from "~/t3/components/ui/Menu";

const ACTIONS = [
  { id: "rename", title: "Rename", image: "pencil" },
  { id: "followUp", title: "Draft follow-up", image: "envelope" },
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

export function MeetingMenu({ disabled, onRename, onFollowUp, onDelete }: { disabled: boolean; onRename: () => void; onFollowUp?: () => void; onDelete: () => void }) {
  return (
    <Menu accessible accessibilityLabel="Meeting options" accessibilityRole="button" actions={disabled ? [] : onFollowUp ? ACTIONS : ACTIONS.filter((action) => action.id !== "followUp")}
      onPressAction={({ nativeEvent }) => { if (nativeEvent.event === "rename") onRename(); else if (nativeEvent.event === "followUp") onFollowUp?.(); else if (nativeEvent.event === "delete") onDelete(); }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Meeting options" disabled={disabled} hitSlop={8} className="min-h-[44px] min-w-[44px] items-center justify-center">
        <SymbolView name="ellipsis" size={20} tintColorClassName={disabled ? "accent-icon-subtle" : "accent-icon"} type="monochrome" />
      </Pressable>
    </Menu>
  );
}
