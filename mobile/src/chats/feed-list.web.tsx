/**
 * The web build's list (feed-list.tsx is the phone's): Legend List without the keyboard parts, which have no
 * keyboard to follow in a browser, and the composer in the page's flow under it.
 */
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import type { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useSharedValue } from "react-native-reanimated";

export type { LegendListRef as FeedListRef } from "@legendapp/list/react-native";

type Props = Record<string, unknown> & { ref?: unknown };

function WebFeedList({ contentInsetEndAdjustment: _inset, keyboardOffset: _offset, freeze: _freeze, keyboardLiftBehavior: _lift,
  applyWorkaroundForContentInsetHitTestBug: _workaround, keyboardDismissMode: _dismiss, ...props }: Props) {
  return <LegendList {...(props as Parameters<typeof LegendList>[0])} />;
}

export const FeedList = WebFeedList as unknown as typeof KeyboardAwareLegendList;

/** The phone's useKeyboardScrollToEnd, with no keyboard to close or wait for. */
export function useScrollToEnd({ listRef }: { listRef: { current: Pick<LegendListRef, "scrollToEnd"> | null } }) {
  const freeze = useSharedValue(false);
  return {
    freeze,
    scrollMessageToEnd: async ({ animated }: { animated: boolean; closeKeyboard: boolean }) => {
      await listRef.current?.scrollToEnd({ animated });
    },
  };
}

export const COMPOSER_OVERLAYS = false;

export function ComposerDock({ children }: { offset: number; children: ReactNode }) {
  return <View>{children}</View>;
}
