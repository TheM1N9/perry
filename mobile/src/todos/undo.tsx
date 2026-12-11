/**
 * What a to-do action just did, with Undo, for 5 seconds; or what didn't go through. One at a time: a new one
 * replaces the last. It is said on the To-dos tab, so a Delete from the edit sheet shows once the sheet closes.
 *
 * It sits above the tab bar, where a thumb can reach it, as PR4's Undo notice does (src/t3/features/home/
 * ThreadUndoNotice.tsx): on an iPhone the screen runs under the tab bar, whose height is in the tab's safe area.
 */
import { createContext, use, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { usePerry } from "~/perry/provider";
import { Toast } from "~/t3/components/ui/Toast";
import { haptic } from "~/ui/haptic";

export type TodoNotice = { readonly message: string; readonly undo?: () => void; readonly failed?: boolean };
type Said = TodoNotice & { readonly id: number };

/** How long Undo stays offered; a failure stays a little longer, to be read. */
const UNDO_MS = 5000;
const FAILED_MS = 8000;

const SayTodo = createContext<(notice: TodoNotice) => void>(() => {});
const CurrentNotice = createContext<{ notice: Said | null; clear: (id: number) => void }>({
  notice: null, clear: () => {},
});

export function useSayTodo() {
  return use(SayTodo);
}

/** A notice and its timer belong to the pairing, including while another screen is open. */
export function TodoNotices({ children }: { children: ReactNode }) {
  const online = usePerry().connection.status === "online";
  const active = useRef(false);
  const next = useRef(0);
  const [notice, setNotice] = useState<Said | null>(null);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const say = useCallback((said: TodoNotice) => {
    if (active.current) setNotice({ ...said, id: ++next.current });
  }, []);
  const clear = useCallback((id: number) => {
    setNotice((current) => current?.id === id ? null : current);
  }, []);
  useEffect(() => {
    if (!online && notice?.undo) clear(notice.id);
  }, [notice, online, clear]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => clear(notice.id), notice.failed ? FAILED_MS : UNDO_MS);
    return () => clearTimeout(timer);
  }, [notice, clear]);
  return <SayTodo value={say}><CurrentNotice value={{ notice, clear }}>{children}</CurrentNotice></SayTodo>;
}

export function TodoUndoNotice() {
  const { notice, clear } = use(CurrentNotice);
  const online = usePerry().connection.status === "online";
  const insets = useSafeAreaInsets();
  if (!notice || (notice.undo && !online)) return null;
  const sides = Platform.OS === "ios" ? { left: 20, right: 20 } : { left: 12, right: 12 };
  // Android's and the web's screens end above their tabs; an iPhone's runs under the tab bar and the home indicator.
  const bottom = (Platform.OS === "ios" ? insets.bottom : 0) + 12;
  const undo = notice.undo;
  return (
    <View key={notice.id} testID="todo-undo" collapsable={false} pointerEvents="box-none" className="absolute z-[100]" style={{ bottom, ...sides }}>
      {notice.failed
        ? <Toast message={notice.message} tone="danger" dismissMode="button" onDismiss={() => clear(notice.id)} />
        : <Toast message={notice.message} dismissMode="swipe" onDismiss={() => clear(notice.id)}
            action={undo ? { label: "Undo", onPress: () => { haptic.light(); clear(notice.id); undo(); } } : undefined} />}
    </View>
  );
}
