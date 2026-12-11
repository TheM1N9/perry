// From T3 Code's apps/mobile/src/features/home/HomeScreen.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry lifts the home list as T3 runs it: Legend List with T3's row layout animation, draw distance and recycling,
// one open swipe row at a time, swipes off while the list scrolls (the scroll gate), swipe gestures only on the rows
// near the screen, and the Android New chat button's scroll. Perry's edits: the rows, header, footer and empty state
// are the caller's (Perry's chats, src/app/(paired)/(tabs)/(chats)/index.tsx), in place of T3's thread shells,
// shelves, projects, environments, filters and launch splash; the list sits under the native header, which adjusts
// its insets; the Android button's room is kept only while it shows; the list's size and its rows' heights are
// estimated from the window and the row's type sizes, so a cold start paints the rows in the header's first frame; the
// open row is known by its chat rather than its swipeable; a list left at its top is there again when its tab shows
// (ui/keep-top.ts); and the row activation and the trackpad's simultaneous gesture are left out on the web, where a
// browser's list is short and has neither.
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import type { LegendListRef } from "@legendapp/list/react-native";
import { use, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { Platform, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent, type GestureResponderEvent } from "react-native";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useKeepTop } from "~/ui/keep-top";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { ThreadListV2Row, useThreadRowMetrics } from "../threads/thread-list-v2-items";
import { THREAD_LIST_ROW_LAYOUT } from "../threads/threadListAnimations";
import { FabTopContext, useFabScroll } from "./FabScrollContext";
import { createSwipeRowActivation } from "./swipe-row-activation";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "./thread-swipe-actions";

/** A row as the list shows it: T3's row's own props, the list adding its swipe coordination. */
export type HomeListRow = Omit<
  ComponentProps<typeof ThreadListV2Row>,
  "onSwipeableWillOpen" | "onSwipeableClose" | "activationKey" | "simultaneousSwipeGesture" | "showTrailingDivider"
> & { readonly key: string };

interface HomeScreenProps {
  readonly rows: ReadonlyArray<HomeListRow>;
  readonly header?: ReactElement;
  readonly footer?: ReactElement | null;
  /** Shown while there are no rows: loading, offline, nothing found, none yet. */
  readonly empty?: ReactElement | null;
  readonly onEndReached?: () => void;
  /** Anything else the rows read that isn't in them (the clock, the search). */
  readonly extraData?: unknown;
  readonly children?: ReactNode;
}

// Rows away from the viewport skip their swipe actions (see
// swipe-row-activation), so render further ahead: a fast fling then reaches
// rows that are already built instead of rows still being rebuilt.
const THREAD_LIST_V2_DRAW_DISTANCE = 1_000;
const WEB = Platform.OS === "web";

export function HomeScreen(props: HomeScreenProps) {
  // The open row, by its chat: a live update can hand the same row a new swipeable.
  const openSwipeableRef = useRef<{ key: string; methods: SwipeableMethods } | null>(null);
  const homeScrollGesture = useNativeGesture();
  const insets = useSafeAreaInsets();
  const { fabClearance } = useAndroidControlSizing();
  // Room for the Android New chat button only while it shows (not on Settled).
  const fabShown = use(FabTopContext) !== undefined;
  // Stable, as T3's compiler keeps them: the memoized rows get them, and a new one each render redraws every row.
  const handleSwipeableWillOpen = useCallback((methods: SwipeableMethods, key: string) => {
    const open = openSwipeableRef.current;
    // A recycled row's handle is the same one: closing it would close this reveal.
    if (open && open.key !== key && open.methods !== methods) open.methods.close();
    openSwipeableRef.current = { key, methods };
  }, []);

  const handleSwipeableClose = useCallback((_methods: SwipeableMethods, key: string) => {
    if (openSwipeableRef.current?.key === key) {
      openSwipeableRef.current = null;
    }
  }, []);

  const handleScrollBeginDrag = () => {
    openSwipeableRef.current?.methods.close();
  };
  const onFabScroll = useFabScroll();
  const listRef = useRef<LegendListRef>(null);
  // One per list, kept across renders (T3's compiler memoizes it; Perry's build has no compiler).
  const [swipeRowActivation] = useState(createSwipeRowActivation);
  const activateVisibleRows = (rows: ReadonlyArray<HomeListRow>) => {
    const state = listRef.current?.getState();
    if (state === undefined || !(state.end >= 0)) return;
    swipeRowActivation.activate(rows.slice(Math.max(0, state.start - 2), state.end + 3).map((row) => row.key));
  };
  // Status-bar, accessibility and programmatic scrolls bypass the gate; activate visible rows after settling.
  const activationTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(activationTimerRef.current), []);
  const handleListScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    onFabScroll?.(event);
    clearTimeout(activationTimerRef.current);
    activationTimerRef.current = setTimeout(
      () => activateVisibleRows((listRef.current?.getState().data as HomeListRow[] | undefined) ?? []),
      200,
    );
  };
  const trackListTouches = (event: GestureResponderEvent, started: boolean) => {
    const { changedTouches, touches } = event.nativeEvent;
    swipeRowActivation.trackTouches(
      started ? changedTouches.map((touch) => String(touch.identifier)) : [],
      touches.map((touch) => String(touch.identifier)),
    );
  };
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScroll: handleListScroll,
    onScrollBeginDrag: handleScrollBeginDrag,
  });
  // Perry: a list at its top comes back at its top (~/ui/keep-top).
  const { props: keepTop } = useKeepTop((y) => listRef.current?.getNativeScrollRef()?.scrollTo({ y, animated: false }));
  const { rows } = props;
  // A one-line row: its padding (py-2.5), the title, the line under it (mt-1) and the divider.
  const screen = useWindowDimensions();
  const metrics = useThreadRowMetrics();
  const estimatedRowHeight = Math.round(20 + metrics.titleLineHeight + 4 + metrics.metadataLineHeight + 1);
  // Reads the list's visible range after commit to enable swipe gestures on those rows.
  useEffect(() => {
    if (swipeEnabled) activateVisibleRows(rows);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- activateVisibleRows reads the list's ref
  }, [swipeEnabled, rows]);

  // The row count too: a row the caller reuses as it was keeps its object, and its trailing divider follows the count.
  const extraData = useMemo(() => ({ extra: props.extraData, count: rows.length }), [props.extraData, rows.length]);
  const renderItem = ({ item, index }: { readonly item: HomeListRow; readonly index: number }) => {
    const { key: _key, ...row } = item;
    return (
      <ThreadListV2Row
        {...row}
        showTrailingDivider={index < rows.length - 1}
        onSwipeableClose={handleSwipeableClose}
        onSwipeableWillOpen={handleSwipeableWillOpen}
        simultaneousSwipeGesture={WEB ? undefined : homeScrollGesture}
        activationKey={item.key}
      />
    );
  };

  const list = (
    <AnimatedLegendList
      itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}
      ref={listRef}
      onLoad={() => activateVisibleRows(rows)}
      onTouchStart={(event) => { keepTop.onTouchStart(); trackListTouches(event, true); }}
      onTouchEnd={(event) => trackListTouches(event, false)}
      onTouchCancel={(event) => trackListTouches(event, false)}
      data={rows as HomeListRow[]}
      renderItem={renderItem}
      keyExtractor={(item) => item.key}
      estimatedItemSize={estimatedRowHeight}
      estimatedListSize={{ width: screen.width, height: screen.height }}
      drawDistance={THREAD_LIST_V2_DRAW_DISTANCE}
      recycleItems
      extraData={extraData}
      ListHeaderComponent={props.header}
      ListFooterComponent={props.footer}
      ListEmptyComponent={props.empty}
      onEndReached={props.onEndReached}
      onEndReachedThreshold={0.5}
      style={{ flex: 1 }}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustsScrollIndicatorInsets={Platform.OS === "ios"}
      showsVerticalScrollIndicator={false}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      {...scrollGateHandlers}
      onScrollEndDrag={(event) => { scrollGateHandlers.onScrollEndDrag(); keepTop.onScrollEndDrag(event); }}
      onMomentumScrollEnd={(event) => { scrollGateHandlers.onMomentumScrollEnd(); keepTop.onMomentumScrollEnd(event); }}
      onScrollToTop={keepTop.onScrollToTop}
      scrollToOverflowEnabled={keepTop.scrollToOverflowEnabled}
      scrollEventThrottle={16}
      contentContainerStyle={{
        flexGrow: 1,
        paddingBottom: Platform.OS === "android" ? Math.max(insets.bottom, 16) + (fabShown ? fabClearance : 0) : 24,
      }}
    />
  );

  return (
    <View className="flex-1 bg-screen">
      <SwipeableScrollGateProvider enabled={swipeEnabled} activation={WEB ? undefined : swipeRowActivation}>
        {Platform.OS === "ios" ? <GestureDetector gesture={homeScrollGesture}>{list}</GestureDetector> : list}
      </SwipeableScrollGateProvider>
      {props.children}
    </View>
  );
}
