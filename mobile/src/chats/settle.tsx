/**
 * Settled chats on the phone (convex/settle.ts, after T3 Code's): swipe a chat to settle it, Undo in a notice instead
 * of a confirmation, a Settled screen to bring one back, and the days in Settings. A Perry from before settling has
 * none of it, and the app then shows none of it. The list's swipe and notice are T3's (src/t3/features/home).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Alert, Pressable, StyleSheet, View } from "react-native";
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

/** What the Undo notice says: a chat just settled (with Undo), just brought back, or what went wrong. */
export type Undo = { id: string; title: string; settled: boolean; error?: string; note?: string };

/** Settle and unsettle, with the Undo notice's state: the chat just settled, for a few seconds. Each says whether it worked. */
export function useSettleChat(key: string) {
  const settleChat = useMutation(api.settle.settleChat);
  const unsettleChat = useMutation(api.settle.unsettleChat);
  const [undo, setUndo] = useState<Undo | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // The notice showing, as set: a settle's answer extends its Undo only while that notice is still up.
  const current = useRef<Undo | null>(null);
  const show = (next: typeof undo, ms = 5000) => {
    clearTimeout(timer.current);
    current.current = next;
    setUndo(next);
    if (next) timer.current = setTimeout(() => { current.current = null; setUndo(null); }, ms);
  };
  // The last settle sent, and whether Perry took it: Undo waits for it, so it never reaches Perry first.
  const pending = useRef<Promise<boolean>>(Promise.resolve(true));
  // Each settle or unsettle numbers its notice: an older one's answer doesn't take a newer one's notice.
  const latest = useRef(0);
  const settle = async (chat: { id: string; title: string }): Promise<boolean> => {
    const op = ++latest.current;
    // Undo shows as the row leaves, as T3's does; Perry's answer can still turn it into a note or a refusal. Its
    // seconds count from that answer, so a slow one doesn't eat them; until then it waits for as long as a send might.
    const shown: Undo = { id: chat.id, title: chat.title, settled: true };
    show(shown, 60_000);
    const sent = settleChat({ key, id: chat.id });
    // Whether this swipe settled it: one already settled elsewhere leaves nothing for Undo to take back.
    pending.current = sent.then((done) => done.changed !== false, () => false);
    try {
      const done = await sent;
      // Already settled elsewhere (another app, an agent): nothing of this swipe's to undo.
      if (done.changed === false && op === latest.current) show({ id: chat.id, title: chat.title, settled: true, note: `“${chat.title}” was already settled` });
      else if (current.current === shown) show(shown);
      AccessibilityInfo.announceForAccessibility(`Settled ${chat.title}`);
      return true;
    } catch (cause) {
      // A refusal is said even over a newer notice: its row comes back, and why it did matters more than that Undo.
      show({ id: chat.id, title: chat.title, settled: false, error: `Couldn't settle it: ${errorText(cause)}` }, 8000);
      return false;
    }
  };
  const unsettle = async (chat: { id: string; title: string }, asUndo = false): Promise<boolean> => {
    // An Undo of a settle Perry refused, or of a chat that was already settled, has nothing to undo; the notice says so.
    // Numbered before the wait: a settle that starts meanwhile is newer, and keeps its notice.
    const before = latest.current;
    // An Undo tapped before Perry answered the settle: the answer doesn't bring its notice back for five more seconds.
    if (asUndo) current.current = null;
    if (asUndo && !(await pending.current)) return true;
    const op = latest.current === before ? ++latest.current : -1;
    try {
      await unsettleChat({ key, id: chat.id, ...(asUndo ? { undo: true } : {}) });
      if (op === latest.current) show(asUndo ? null : { id: chat.id, title: chat.title, settled: false }, 3000);
      return true;
    } catch (cause) {
      show({ id: chat.id, title: chat.title, settled: false, error: `Couldn't unsettle it: ${errorText(cause)}` }, 8000);
      return false;
    }
  };
  const dismiss = useCallback(() => { clearTimeout(timer.current); current.current = null; setUndo(null); }, []);
  return { settle, unsettle, undo, dismiss };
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

const styles = StyleSheet.create({
  barAction: { minHeight: TARGET, minWidth: TARGET, alignItems: "center", justifyContent: "center" },
  line: { flexDirection: "row", alignItems: "center", gap: space[2], marginTop: space[2], paddingLeft: space[3], borderRadius: radius.md },
});
