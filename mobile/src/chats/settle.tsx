/**
 * Settled chats on the phone (convex/settle.ts, after T3 Code's): swipe a chat to settle it, Undo in a bar instead of
 * a confirmation, a Settled screen to bring one back, and the days in Settings. A Perry from before settling has
 * none of it, and the app then shows none of it.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode } from "react";
import { AccessibilityInfo, Alert, Animated, PanResponder, Platform, Pressable, StyleSheet, View } from "react-native";
import { BackendError, functionName } from "@/client/backend";
import { useConvex, useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { errorText } from "@/lib/format";
import { deletesIn } from "@/lib/settled";
import { usePerry } from "~/perry/provider";
import { font, radius, space, TARGET, useColors } from "~/theme";
import { Text } from "~/ui";

export type Retention = { autoSettleDays: number | null; deleteSettledDays: number | null; lastCleanup: { at: number; chats: number; bytes: number } | null };

/**
 * A live query the paired Perry may not have: `missing` once it says it has no such function (it is older), so the
 * screen leaves the feature out instead of failing.
 */
export function useLiveMaybe<T>(name: string, args: Record<string, unknown> | null): { value?: T; missing: boolean; error?: Error } {
  const client = useConvex();
  const argsKey = args ? JSON.stringify(args) : null;
  const subscribe = useCallback((listener: () => void) => argsKey ? client.subscribe(name, JSON.parse(argsKey), listener) : () => {}, [client, name, argsKey]);
  const read = () => argsKey ? client.snapshot(name, JSON.parse(argsKey)) : { loaded: false } as { value?: unknown; error?: Error; loaded: boolean };
  // The snapshot object changes with every read; its parts are what the screen compares.
  const version = useSyncExternalStore(subscribe, () => { const state = read(); return state.error ? `e:${state.error.message}` : state.loaded ? `v:${JSON.stringify(state.value)}` : "loading"; });
  const state = read();
  void version;
  const missing = state.error instanceof BackendError && state.error.status === 404;
  return { value: state.loaded ? state.value as T : undefined, missing, ...(state.error && !missing ? { error: state.error } : {}) };
}

export const retentionName = functionName(api.settle.getRetention);
export const settledCountName = functionName(api.settle.settledCount);

/** What the Undo bar says: a chat just settled (with Undo), just brought back, or what went wrong. */
type Undo = { id: string; title: string; settled: boolean; error?: string; note?: string };

/** Settle and unsettle, with the Undo bar's state: the chat just settled, for a few seconds. */
export function useSettleChat(key: string) {
  const settleChat = useMutation(api.settle.settleChat);
  const unsettleChat = useMutation(api.settle.unsettleChat);
  const [undo, setUndo] = useState<Undo | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = (next: typeof undo, ms = 6000) => {
    clearTimeout(timer.current);
    setUndo(next);
    if (next) timer.current = setTimeout(() => setUndo(null), ms);
  };
  const settle = async (chat: { id: string; title: string }) => {
    try {
      const done = await settleChat({ key, id: chat.id });
      // Already settled elsewhere (another app, an agent): nothing of this swipe's to undo.
      show(done.changed === false ? { id: chat.id, title: chat.title, settled: true, note: `“${chat.title}” was already settled` } : { id: chat.id, title: chat.title, settled: true });
      AccessibilityInfo.announceForAccessibility(`Settled ${chat.title}`);
    } catch (cause) {
      show({ id: chat.id, title: chat.title, settled: false, error: `Couldn't settle it: ${errorText(cause)}` }, 8000);
    }
  };
  const unsettle = async (chat: { id: string; title: string }, asUndo = false) => {
    try {
      await unsettleChat({ key, id: chat.id, ...(asUndo ? { undo: true } : {}) });
      show(asUndo ? null : { id: chat.id, title: chat.title, settled: false }, 3000);
    } catch (cause) {
      show({ id: chat.id, title: chat.title, settled: false, error: `Couldn't unsettle it: ${errorText(cause)}` }, 8000);
    }
  };
  const dismiss = useCallback(() => { clearTimeout(timer.current); setUndo(null); }, []);
  return { settle, unsettle, undo, dismiss };
}

/** At the foot of the list: "Settled “Trip plan” · Undo", or what went wrong. */
export function UndoBar({ undo, onUndo, onDismiss }: { undo: Undo | null; onUndo: () => void; onDismiss: () => void }) {
  const colors = useColors();
  if (!undo) return null;
  const { settled } = undo;
  return (
    <View accessibilityLiveRegion="polite" testID="undo-bar" style={[styles.bar, { backgroundColor: colors.foreground }]}>
      <Text numberOfLines={2} style={{ flex: 1, color: colors.background }}>
        {undo.error ?? undo.note ?? (settled ? `Settled “${undo.title}”` : `“${undo.title}” is back in your chats`)}
      </Text>
      {!undo.error && !undo.note && settled ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Undo" onPress={onUndo} hitSlop={8} style={styles.barAction}>
          <Text style={[font("semibold"), { color: colors.background }]}>Undo</Text>
        </Pressable>
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={onDismiss} hitSlop={8} style={styles.barAction}>
          <Text style={[font("semibold"), { color: colors.background }]}>OK</Text>
        </Pressable>
      )}
    </View>
  );
}

/** In an open chat's header: Settle, or Unsettle once it is; refused with why while Perry is replying. */
export function SettleControl({ id, title, settled, running, offline }: { id: string; title: string; settled: boolean; running: boolean; offline: boolean }) {
  const { session } = usePerry();
  const colors = useColors();
  const { settle, unsettle, undo, dismiss } = useSettleChat(session!.server.key);
  const why = settled ? null : running ? "Perry is still replying here." : null;
  // The line above the chat says it settled; only a refusal needs saying here.
  useEffect(() => {
    if (!undo) return;
    if (undo.error) Alert.alert(undo.error);
    dismiss();
  }, [undo, dismiss]);
  const off = offline || Boolean(why);
  return (
    <Pressable testID="settle-button" accessibilityRole="button" accessibilityLabel={settled ? "Unsettle" : "Settle"} accessibilityHint={why ?? undefined} accessibilityState={{ disabled: off }}
      disabled={off} onPress={() => void (settled ? unsettle({ id, title }) : settle({ id, title }))} hitSlop={8}
      style={({ pressed }) => ({ minHeight: TARGET, minWidth: TARGET, alignItems: "center", justifyContent: "center", opacity: off ? 0.4 : pressed ? 0.6 : 1 })}>
      <Text style={{ color: colors.primary, ...font("medium") }}>{settled ? "Unsettle" : "Settle"}</Text>
    </Pressable>
  );
}

/** Above a settled chat: since when, when it goes, and the way back (T3's status line). */
export function SettledLine({ id, title, settledAt, deletesAt, offline }: { id: string; title: string; settledAt: number; deletesAt?: number; offline: boolean }) {
  const { session } = usePerry();
  const colors = useColors();
  const { unsettle } = useSettleChat(session!.server.key);
  const day = new Date(settledAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    <View testID="settled-line" accessibilityRole="summary" style={[styles.line, { backgroundColor: colors.muted }]}>
      <Text variant="muted" style={{ flex: 1 }}>Settled {day}{deletesAt !== undefined ? ` · ${deletesIn(deletesAt)}` : ""}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Unsettle" disabled={offline} onPress={() => void unsettle({ id, title }, true)} hitSlop={8} style={[styles.barAction, { opacity: offline ? 0.4 : 1 }]}>
        <Text style={{ color: colors.primary, ...font("medium") }}>Unsettle</Text>
      </Pressable>
    </View>
  );
}

/** The web's element under a row, which takes DOM listeners (react-native-web hands it over as the ref). */
type Clickable = {
  addEventListener?: (type: "click", listener: (event: { stopPropagation(): void; preventDefault(): void }) => void, capture: boolean) => void;
  removeEventListener?: (type: "click", listener: (event: { stopPropagation(): void; preventDefault(): void }) => void, capture: boolean) => void;
};

/** How far a row moves before letting go settles it. */
const SWIPE_AT = 96;

/**
 * A row that settles (or unsettles) when swiped to the left past SWIPE_AT, the word showing behind it as it goes;
 * a shorter swipe springs back. VoiceOver and TalkBack get the same as an action on the row.
 */
export function Swipeable({ label, onSwipe, disabled, children }: { label: string; onSwipe: () => void; disabled?: boolean; children: ReactNode }) {
  const colors = useColors();
  const x = useRef(new Animated.Value(0)).current;
  const latest = useRef({ onSwipe, disabled });
  latest.current = { onSwipe, disabled };
  // When a drag last ended: on the web a press is the click that ends any drag, and that click is the swipe's, not a tap.
  const dragged = useRef(0);
  const row = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    const node = row.current as unknown as Clickable | null;
    if (Platform.OS !== "web" || !node?.addEventListener) return;
    const swallow = (event: { stopPropagation(): void; preventDefault(): void }) => {
      if (Date.now() - dragged.current < 400) { event.stopPropagation(); event.preventDefault(); }
    };
    node.addEventListener("click", swallow, true);
    return () => node.removeEventListener?.("click", swallow, true);
  }, []);
  const responder = useRef(PanResponder.create({
    // Only a sideways drag: a vertical one scrolls the list.
    onMoveShouldSetPanResponder: (_, gesture) => !latest.current.disabled && Math.abs(gesture.dx) > 12 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5,
    onPanResponderMove: (_, gesture) => x.setValue(Math.min(0, gesture.dx)),
    onPanResponderRelease: (_, gesture) => {
      dragged.current = Date.now();
      if (gesture.dx <= -SWIPE_AT) {
        Animated.timing(x, { toValue: -400, duration: 160, useNativeDriver: true }).start(() => { x.setValue(0); latest.current.onSwipe(); });
      } else {
        Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start();
      }
    },
    onPanResponderTerminate: () => { dragged.current = Date.now(); Animated.spring(x, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start(); },
  })).current;
  useEffect(() => () => x.stopAnimation(), [x]);
  return (
    <View accessibilityActions={disabled ? [] : [{ name: "settle", label }]} onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === "settle") onSwipe(); }}>
      <View style={[StyleSheet.absoluteFill, styles.behind, { backgroundColor: colors.brandSoft }]} importantForAccessibility="no-hide-descendants">
        <Text style={[font("semibold"), { color: colors.primary }]}>{label}</Text>
      </View>
      <Animated.View ref={row} {...responder.panHandlers} testID="swipe-row" style={{ transform: [{ translateX: x }], backgroundColor: colors.background }}>
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { position: "absolute", left: space[4], right: space[4], bottom: space[4], minHeight: TARGET, flexDirection: "row", alignItems: "center", gap: space[3], paddingHorizontal: space[4], paddingVertical: space[2], borderRadius: radius.lg },
  barAction: { minHeight: TARGET, minWidth: TARGET, alignItems: "center", justifyContent: "center" },
  behind: { alignItems: "flex-end", justifyContent: "center", paddingHorizontal: space[4] },
  line: { flexDirection: "row", alignItems: "center", gap: space[2], marginTop: space[2], paddingLeft: space[3], borderRadius: radius.md },
});
