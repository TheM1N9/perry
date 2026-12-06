/**
 * A tab's list that was at its top is at its top when the tab shows again. While another tab or a chat covers it,
 * iPhone forgets the room the header takes; a list that changes height then (a connection lost, a new row) would come
 * back with its first lines under the title.
 */
import { useFocusEffect } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { Platform, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";

/** Give the list what this returns; `scrollTo` moves it to an offset at once. */
export function useKeepTop(scrollTo: (y: number) => void) {
  const top = -useHeaderHeight();
  const latest = useRef({ top, scrollTo });
  useEffect(() => { latest.current = { top, scrollTo }; });
  // Where the owner left it: only their own scrolling moves it from the top.
  const atTop = useRef(true);
  const shown = useRef(false);
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== "ios") return;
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
    return { onScrollEndDrag: ended, onMomentumScrollEnd: ended, onScrollToTop: () => { atTop.current = true; } };
  }, []);
}
