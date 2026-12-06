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

/** Give the list what this returns; `scrollTo` moves it to an offset at once. `elsewhere`: it is being taken to one of its rows, which stands. */
export function useKeepTop(scrollTo: (y: number) => void, elsewhere = false) {
  const top = -useHeaderHeight();
  const latest = useRef({ top, scrollTo });
  useEffect(() => { latest.current = { top, scrollTo }; });
  // Where the owner left it: only their own scrolling moves it from the top.
  const atTop = useRef(true);
  useLayoutEffect(() => { if (elsewhere) atTop.current = false; }, [elsewhere]);
  const shown = useRef(false);
  useFocusEffect(useCallback(() => {
    if (!NATIVE_LIQUID_GLASS_SUPPORTED) return;
    // The first time there is nothing to put back.
    if (!shown.current) { shown.current = true; return; }
    const put = () => { if (atTop.current) latest.current.scrollTo(latest.current.top); };
    put();
    // Again once the screen is back in place, with its header's room.
    let frame = requestAnimationFrame(() => { put(); frame = requestAnimationFrame(put); });
    return () => cancelAnimationFrame(frame);
  }, []));
  return useMemo(() => {
    const ended = (event: NativeSyntheticEvent<NativeScrollEvent>) => { atTop.current = event.nativeEvent.contentOffset.y <= latest.current.top + 1; };
    // The top is above 0 by the header, where a scroll doesn't go unless it is let.
    return { scrollToOverflowEnabled: true, onScrollEndDrag: ended, onMomentumScrollEnd: ended, onScrollToTop: () => { atTop.current = true; } };
  }, []);
}
