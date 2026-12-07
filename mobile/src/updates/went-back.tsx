/** Said once, when the app went back from an update that didn't work (app-update.ts). */
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Toast } from "~/t3/components/ui/Toast";
import { closeBackNotice, useBackNotice } from "./app-update";

export function WentBackNotice() {
  const shown = useBackNotice();
  const insets = useSafeAreaInsets();
  if (!shown) return null;
  return (
    <View testID="app-went-back" collapsable={false} pointerEvents="box-none" className="absolute z-[100]" style={{ bottom: insets.bottom + 84, left: 20, right: 20 }}>
      <Toast message="The last update didn't work, so the app went back to the one before." tone="warning" dismissMode="button" onDismiss={closeBackNotice} opaque />
    </View>
  );
}
