/**
 * What a Library action did, said once on the Library tab after its page closes: a file Delete took out of the Library
 * but couldn't delete from the computer says so, as the desktop's toast does. One at a time, for a few seconds; it sits
 * above the tab bar, as the To-dos tab's notice does (src/todos/undo.tsx).
 */
import { useEffect, useSyncExternalStore } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Toast } from "~/t3/components/ui/Toast";

const SHOWN_MS = 6000;

let said: { message: string; id: number } | null = null;
let next = 0;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };

export function sayLibrary(message: string) {
  said = { message, id: ++next };
  notify();
}

function clear(id: number) {
  if (said?.id !== id) return;
  said = null;
  notify();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => said;

export function LibraryNotice() {
  const notice = useSyncExternalStore(subscribe, read, read);
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => clear(notice.id), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  const sides = Platform.OS === "ios" ? { left: 20, right: 20 } : { left: 12, right: 12 };
  // An iPhone's screen runs under the tab bar and the home indicator; Android's and the web's end above their tabs.
  const bottom = (Platform.OS === "ios" ? insets.bottom : 0) + 12;
  return (
    <View key={notice.id} testID="library-notice" collapsable={false} pointerEvents="box-none" className="absolute z-[100]" style={{ bottom, ...sides }}>
      <Toast message={notice.message} dismissMode="swipe" onDismiss={() => clear(notice.id)} />
    </View>
  );
}
