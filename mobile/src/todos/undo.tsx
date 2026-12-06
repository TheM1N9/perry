/**
 * What a to-do action just did, with Undo, for 5 seconds; or what didn't go through. One at a time: a new one
 * replaces the last. It is said on the To-dos tab, so a Delete from the edit sheet shows once the sheet closes.
 *
 * It sits above the tab bar, where a thumb can reach it, as PR4's Undo notice does (src/t3/features/home/
 * ThreadUndoNotice.tsx): on an iPhone the screen runs under the tab bar, whose height is in the tab's safe area.
 */
import { useEffect, useSyncExternalStore } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Toast } from "~/t3/components/ui/Toast";

export type TodoNotice = { readonly message: string; readonly undo?: () => void; readonly failed?: boolean };
type Said = TodoNotice & { readonly id: number };

/** How long Undo stays offered; a failure stays a little longer, to be read. */
const UNDO_MS = 5000;
const FAILED_MS = 8000;

let said: Said | null = null;
let next = 0;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };

export function sayTodo(notice: TodoNotice) {
  said = { ...notice, id: ++next };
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

export function TodoUndoNotice() {
  const notice = useSyncExternalStore(subscribe, read, read);
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => clear(notice.id), notice.failed ? FAILED_MS : UNDO_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  const sides = Platform.OS === "ios" ? { left: 20, right: 20 } : { left: 12, right: 12 };
  // Android's and the web's screens end above their tabs; an iPhone's runs under the tab bar and the home indicator.
  const bottom = (Platform.OS === "ios" ? insets.bottom : 0) + 12;
  const undo = notice.undo;
  return (
    <View key={notice.id} testID="todo-undo" collapsable={false} pointerEvents="box-none" className="absolute z-[100]" style={{ bottom, ...sides }}>
      {notice.failed
        ? <Toast message={notice.message} tone="danger" dismissMode="button" onDismiss={() => clear(notice.id)} />
        : <Toast message={notice.message} dismissMode="swipe" onDismiss={() => clear(notice.id)}
            action={undo ? { label: "Undo", onPress: () => { clear(notice.id); undo(); } } : undefined} />}
    </View>
  );
}
