/**
 * The chat's list and the composer's dock on a phone, as T3 Code's ThreadDetailScreen has them: Legend List's
 * keyboard-aware list, which keeps the newest message above the keyboard as it moves, and the composer floating
 * over the list's end in a KeyboardStickyView. The web build has neither keyboard (feed-list.web.tsx).
 */
import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";

export { KeyboardAwareLegendList as FeedList, useKeyboardScrollToEnd as useScrollToEnd } from "@legendapp/list/keyboard";
export type { LegendListRef as FeedListRef } from "@legendapp/list/react-native";

/** The composer floats over the list's end, which the list leaves room for (its end inset). */
export const COMPOSER_OVERLAYS = true;

/** Over the whole screen, so its bottom-anchored child moves with the keyboard from a fixed frame (T3's comment). */
export function ComposerDock({ offset, children }: { offset: number; children: ReactNode }) {
  const style: StyleProp<ViewStyle> = { position: "absolute", bottom: 0, left: 0, right: 0, top: 0 };
  return (
    <KeyboardStickyView pointerEvents="box-none" style={style} offset={{ closed: 0, opened: offset }}>
      {children}
    </KeyboardStickyView>
  );
}
