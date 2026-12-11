/**
 * The app's haptics, one way: a tap you feel for what the screen has just done. Nothing on the web, nothing while the
 * app isn't in front, nothing when it fails, and nothing once Settings → Haptics is off (kept on this phone, on by
 * default). Reduce Motion doesn't switch them off: Apple's advice is to keep the haptic and drop the motion.
 *
 * Android's vibration is coarse, so only `select`, `rigid`, `success`, `warning` and `error` fire there; `light`,
 * `medium` and `soft` are left out.
 */
import * as Haptics from "expo-haptics";
import { useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { readKept, writeKept } from "~/chats/kept";

const KEPT = "haptics";
const android = Platform.OS === "android";
const native = Platform.OS === "ios" || android;

let enabled = true;
/** Whether it was switched before the kept answer came: the newer pick stands. */
let switched = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const changed = () => listeners.forEach((listener) => listener());
if (native) void readKept<{ on: boolean }>(KEPT).then((kept) => { if (kept?.on === false && !switched) { enabled = false; changed(); } });

export const useHaptics = () => useSyncExternalStore(subscribe, () => enabled, () => enabled);
export function setHaptics(on: boolean) {
  enabled = on;
  switched = true;
  writeKept(KEPT, { on });
  changed();
}

function fire(run: () => Promise<void>, coarse = false) {
  if (!native || !enabled || (coarse && android) || AppState.currentState !== "active") return;
  try { run().catch(() => undefined); } catch { /* No haptic engine: nothing to feel. */ }
}

const impact = (style: Haptics.ImpactFeedbackStyle, coarse = false) => () => fire(() => Haptics.impactAsync(style), coarse);
const notify = (type: Haptics.NotificationFeedbackType) => () => fire(() => Haptics.notificationAsync(type));

export const haptic = {
  /** A choice moved: a tab, a segment, a pick from a list. */
  select: () => fire(() => Haptics.selectionAsync()),
  /** A small tap done: an untick, Undo, Decline, a copy, a swipe going through. */
  light: impact(Haptics.ImpactFeedbackStyle.Light, true),
  /** A bigger action started or ended: Stop, pause. */
  medium: impact(Haptics.ImpactFeedbackStyle.Medium, true),
  /** A firm start: a recording beginning. */
  rigid: impact(Haptics.ImpactFeedbackStyle.Rigid),
  /** A swipe reaching the point where letting go will act. */
  soft: impact(Haptics.ImpactFeedbackStyle.Soft, true),
  /** It worked. */
  success: notify(Haptics.NotificationFeedbackType.Success),
  /** It needs a second look, or is about to be hard to undo. */
  warning: notify(Haptics.NotificationFeedbackType.Warning),
  /** It failed. */
  error: notify(Haptics.NotificationFeedbackType.Error),
};
