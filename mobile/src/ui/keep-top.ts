/**
 * A tab's list that was at its top is at its top when the tab shows again. While another tab or a chat covers it,
 * iPhone forgets the room the header takes; a list that changes height then (a connection lost, a new row) would come
 * back with its first lines under the title. Only where the list goes under the header: with Liquid Glass.
 */
import { useFocusEffect } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "~/t3/native/native-glass";

/** How long a tab takes to come back into place, at most. */
const SETTLES_MS = 600;

/**
 * Give the list the `props`; `scrollTo` moves it to an offset at once, also past its ends (scrollToOverflowEnabled), as
 * the top is while the header's room is forgotten. `elsewhere`: one of its rows is about to be shown, so it isn't moved
 * meanwhile: call `settle` before looking where the row is, and `moved` when that scrolls the list.
 */
export function useKeepTop(scrollTo: (y: number) => void, elsewhere = false) {
  const top = -useHeaderHeight();
  const latest = useRef({ top, scrollTo, elsewhere });
  useLayoutEffect(() => { latest.current = { top, scrollTo, elsewhere }; });
  // Where the owner left it: only their own scrolling moves it from the top.
  const atTop = useRef(true);
  const shown = useRef(false);
  const touched = useRef(false);
  const settle = useCallback(() => { if (NATIVE_LIQUID_GLASS_SUPPORTED && atTop.current) latest.current.scrollTo(latest.current.top); }, []);
  const put = useCallback(() => { if (!latest.current.elsewhere) settle(); }, [settle]);
  useFocusEffect(useCallback(() => {
    if (!NATIVE_LIQUID_GLASS_SUPPORTED) return;
    // The first time there is nothing to put back.
    if (!shown.current) { shown.current = true; return; }
    touched.current = false;
    put();
    // Again while the screen comes back into place, with its header's room: iPhone moves the list once more then.
    const until = Date.now() + SETTLES_MS;
    let frame = requestAnimationFrame(function again() {
      if (touched.current) return;
      put();
      if (Date.now() < until) frame = requestAnimationFrame(again);
    });
    return () => cancelAnimationFrame(frame);
  }, [put]));
  // The row was in view already, or is gone: what was held back is done now, unless the owner has the list in hand.
  const held = useRef(elsewhere);
  useEffect(() => { if (NATIVE_LIQUID_GLASS_SUPPORTED && held.current && !elsewhere && !touched.current) put(); held.current = elsewhere; }, [elsewhere, put]);
  return useMemo(() => {
    const ended = (event: NativeSyntheticEvent<NativeScrollEvent>) => { atTop.current = event.nativeEvent.contentOffset.y <= latest.current.top + 1; };
    // The top is above 0 by the header, where a scroll doesn't go unless it is let.
    return {
      props: { scrollToOverflowEnabled: true, onTouchStart: () => { touched.current = true; }, onScrollEndDrag: ended, onMomentumScrollEnd: ended, onScrollToTop: () => { atTop.current = true; } },
      moved: () => { atTop.current = false; },
      settle,
    };
  }, [settle]);
}
