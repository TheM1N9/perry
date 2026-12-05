/**
 * A meeting's header menu, as the desktop's Meeting options (components/dashboard/screens/meetings.tsx): Rename and
 * Delete, in the system's own menu (T3's Menu, UIMenu on an iPhone). `meeting-menu.web.tsx` is the browser's.
 */
import { Pressable } from "react-native";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { Menu } from "~/t3/components/ui/Menu";

const ACTIONS = [
  { id: "rename", title: "Rename", image: "pencil" },
  { id: "delete", title: "Delete", image: "trash", attributes: { destructive: true } },
];

export function MeetingMenu({ disabled, onRename, onDelete }: { disabled: boolean; onRename: () => void; onDelete: () => void }) {
  return (
    <Menu accessible accessibilityLabel="Meeting options" accessibilityRole="button" actions={disabled ? [] : ACTIONS}
      onPressAction={({ nativeEvent }) => { if (nativeEvent.event === "rename") onRename(); else if (nativeEvent.event === "delete") onDelete(); }}>
      <Pressable accessibilityRole="button" accessibilityLabel="Meeting options" disabled={disabled} hitSlop={8} className="h-9 w-9 items-center justify-center">
        <SymbolView name="ellipsis.circle" size={22} tintColorClassName={disabled ? "accent-foreground-muted" : "accent-primary"} type="monochrome" />
      </Pressable>
    </Menu>
  );
}
