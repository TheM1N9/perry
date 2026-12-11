/** Android's ••• button: its choices in a sheet from the bottom. The system's menu view (T3's Menu) opens there only from a touch, not from TalkBack. */
import { useEffect, useRef, useState } from "react";
import { AppState, Modal, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SymbolView, type AppSymbolName } from "~/t3/components/ui/AppSymbol";
import { ListActionRow } from "~/t3/components/ui/ListActionRow";
import { ListSection } from "~/t3/components/ui/ListSection";

/** How long after the sheet closes its choice is carried out at the latest, should Android not say it has gone. */
const GONE_MS = 600;

export type Option = { label: string; icon: AppSymbolName; tone?: "danger"; disabled?: boolean; onPress: () => void };

export function OptionsSheet({ label, testID, disabled, options }: { label: string; testID?: string; disabled?: boolean; options: Option[] }) {
  const [open, setOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const close = () => setOpen(false);
  // A choice is carried out once the sheet's window has gone: until then a field behind it can't open the keyboard.
  const forget = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => forget.current?.(), []);
  const choose = (act: () => void) => {
    forget.current?.();
    const go = () => { forget.current?.(); act(); };
    const back = AppState.addEventListener("focus", go);
    const timer = setTimeout(go, GONE_MS);
    forget.current = () => { back.remove(); clearTimeout(timer); forget.current = undefined; };
    close();
  };
  return (
    <>
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open, disabled: Boolean(disabled) }} disabled={disabled} onPress={() => setOpen(true)} hitSlop={4} className="size-[44px] items-center justify-center active:opacity-60">
        <SymbolView name="ellipsis" size={20} tintColorClassName={disabled ? "accent-icon-subtle" : "accent-icon"} type="monochrome" />
      </Pressable>
      <Modal transparent statusBarTranslucent navigationBarTranslucent visible={open} animationType="fade" onRequestClose={close}>
        <View className="flex-1 bg-backdrop">
          <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={close} className="flex-1" />
          <View className="rounded-t-[28px] bg-sheet-solid px-4 pt-5" style={{ paddingBottom: insets.bottom + 16 }}>
            <ListSection>
              {options.map(({ onPress, ...option }) => <ListActionRow key={option.label} {...option} onPress={() => choose(onPress)} />)}
            </ListSection>
          </View>
        </View>
      </Modal>
    </>
  );
}
