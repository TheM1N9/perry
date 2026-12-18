/**
 * The full-screen viewer, one for the whole app (mounted in app/(paired)/_layout.tsx, opened with `openMedia`): black,
 * the photo or video edge to edge. Swipe sideways for the next, down to put it away (it follows the finger); pinch or
 * double-tap a photo to zoom; a video plays with the phone's own controls and stops when swiped away. A tap shows or
 * hides the bar: Close, the name and "2 / 5", Share (the share sheet, where Save Image and Save Video are), and the
 * Library's details where there are some. Nothing is mounted until it opens; then only the page in view and its two
 * neighbours, so at most three pictures and one video player (the page in view's) are held, all let go on closing.
 */
import * as Sharing from "expo-sharing";
import { StatusBar } from "expo-status-bar";
import { useVideoPlayer, VideoView } from "expo-video";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Modal, Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import {
  GestureDetector, GestureHandlerRootView, GestureStateManager, useExclusiveGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture,
} from "react-native-gesture-handler";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { bytes, errorText } from "@/lib/format";
import { SymbolView, type AppSymbolName } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { haptic } from "~/ui/haptic";
import { Picture } from "~/ui/picture";
import { docSymbol } from "./collage";
import { closeMedia, useShownMedia, type MediaItem } from "./media";
import { usePoster } from "./poster";

const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
const MAX_ZOOM = 5;
const DOUBLE_TAP_ZOOM = 2.5;
/** Where a video's own controls are: a drag starting here is theirs (the scrubber), not a swipe. */
const VIDEO_CONTROLS = 120;
/** The bar over the top, which a video is laid out under so its own buttons don't sit beneath ours. */
const BAR = 56;

export function MediaViewerHost() {
  const shown = useShownMedia();
  if (!shown) return null;
  return (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent supportedOrientations={["portrait"]} onRequestClose={() => close.current?.()}>
      <GestureHandlerRootView style={styles.fill}>
        <Viewer key={shown.at} items={shown.items} start={shown.index} />
      </GestureHandlerRootView>
    </Modal>
  );
}

/** The open viewer's animated close, for Android's back. */
const close: { current: (() => void) | null } = { current: null };

function clamp(value: number, low: number, high: number) {
  "worklet";
  return Math.min(Math.max(value, low), high);
}

function Viewer({ items, start }: { items: MediaItem[]; start: number }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [index, setIndex] = useState(start);
  const [chrome, setChrome] = useState(true);
  const count = items.length;
  const item = items[index];

  const page = useSharedValue(start);
  const pageX = useSharedValue(-start * width);
  const appear = useSharedValue(0);
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const axis = useSharedValue(0);
  const zoom = useSharedValue(1);
  const panX = useSharedValue(0);
  const panY = useSharedValue(0);
  const from = useSharedValue({ zoom: 1, x: 0, y: 0, fx: 0, fy: 0 });
  /** The photo in view, as drawn at zoom 1: how far a zoomed one may pan. */
  const content = useSharedValue({ width, height });
  const bar = useSharedValue(1);
  const timed = item.kind === "video" || item.kind === "audio";
  const video = useSharedValue(timed);
  const closing = useSharedValue(false);

  useEffect(() => {
    appear.set(withTiming(1, { duration: 220, easing: EASE_OUT }));
  }, [appear]);
  useEffect(() => { bar.set(withTiming(chrome ? 1 : 0, { duration: 160, easing: EASE_OUT })); }, [chrome, bar]);
  useEffect(() => { video.set(timed); }, [timed, video]);
  // A video's or sound's taps are its controls', so its page always shows the bar (Close and Share).
  useEffect(() => { if (timed) setChrome(true); }, [timed]);
  // Turned the phone, or the window changed size: the page stays in view.
  useEffect(() => { pageX.set(-page.get() * width); }, [width, page, pageX]);

  const finish = useCallback(() => closeMedia(), []);
  const dismiss = useCallback(() => {
    if (closing.get()) return;
    closing.set(true);
    haptic.light();
    appear.set(withTiming(0, { duration: reduced ? 120 : 200, easing: EASE_OUT }, (done) => { if (done) scheduleOnRN(finish); }));
  }, [appear, closing, finish, reduced]);
  useEffect(() => {
    close.current = dismiss;
    return () => { if (close.current === dismiss) close.current = null; };
  }, [dismiss]);

  const turned = useCallback((next: number) => {
    setIndex(next);
    haptic.select();
  }, []);
  const toggle = useCallback(() => setChrome((on) => !on), []);
  /** VoiceOver's swipe up and down on the counter: the next or the one before. */
  const goTo = (next: number) => {
    if (next < 0 || next >= count || next === page.get()) return;
    page.set(next);
    pageX.set(withTiming(-next * width, { duration: reduced ? 0 : 250, easing: EASE_OUT }));
    turned(next);
  };

  const settle = (target: number, velocity: number) => {
    "worklet";
    pageX.set(reduced ? withTiming(-target * width, { duration: 180, easing: EASE_OUT })
      : withSpring(-target * width, { duration: 380, dampingRatio: 1, velocity, overshootClamping: true }));
  };
  const unzoom = () => {
    "worklet";
    zoom.set(withSpring(1, { duration: 300, dampingRatio: 1 }));
    panX.set(withSpring(0, { duration: 300, dampingRatio: 1 }));
    panY.set(withSpring(0, { duration: 300, dampingRatio: 1 }));
  };
  const bounds = (scale: number) => {
    "worklet";
    const { width: w, height: h } = content.get();
    return { x: Math.max(0, (w * scale - width) / 2), y: Math.max(0, (h * scale - height) / 2) };
  };

  const pan = usePanGesture({
    maxPointers: 1,
    activeOffsetX: [-10, 10],
    activeOffsetY: [-10, 10],
    onTouchesDown: (event) => {
      // The video's scrubber and buttons: theirs.
      const touch = event.allTouches[0];
      if (video.get() && touch && touch.y > height - insets.bottom - VIDEO_CONTROLS) GestureStateManager.fail(event.handlerTag);
    },
    onBegin: () => {
      axis.set(0);
      from.set({ zoom: zoom.get(), x: panX.get(), y: panY.get(), fx: 0, fy: 0 });
    },
    onUpdate: (event) => {
      if (closing.get()) return;
      if (zoom.get() > 1.01) {
        const { x, y } = bounds(zoom.get());
        const start = from.get();
        panX.set(clamp(start.x + event.translationX, -x, x));
        panY.set(clamp(start.y + event.translationY, -y, y));
        return;
      }
      if (axis.get() === 0) axis.set(Math.abs(event.translationX) > Math.abs(event.translationY) ? 1 : 2);
      if (axis.get() === 1) {
        const at = page.get();
        // Past the first or the last: it gives, a little.
        const edge = (at === 0 && event.translationX > 0) || (at === count - 1 && event.translationX < 0);
        pageX.set(-at * width + (edge ? event.translationX * 0.25 : event.translationX));
      } else {
        dragX.set(event.translationX);
        dragY.set(event.translationY);
      }
    },
    onDeactivate: (event) => {
      if (closing.get() || zoom.get() > 1.01) return;
      if (axis.get() === 1) {
        const at = page.get();
        let next = at;
        if ((event.translationX < -width / 2 || event.velocityX < -500) && at < count - 1) next = at + 1;
        else if ((event.translationX > width / 2 || event.velocityX > 500) && at > 0) next = at - 1;
        settle(next, event.velocityX);
        if (next !== at) {
          page.set(next);
          scheduleOnRN(turned, next);
        }
      } else if (axis.get() === 2) {
        if (event.translationY > 110 || event.velocityY > 800) {
          closing.set(true);
          scheduleOnRN(haptic.light);
          // It leaves the way the finger threw it.
          if (!reduced) {
            dragY.set(withSpring(height, { duration: 300, dampingRatio: 1, velocity: Math.max(event.velocityY, 600) }));
            dragX.set(withSpring(dragX.get() + event.velocityX * 0.12, { duration: 300, dampingRatio: 1 }));
          }
          appear.set(withTiming(0, { duration: reduced ? 120 : 220, easing: EASE_OUT }, (done) => { if (done) scheduleOnRN(finish); }));
        } else {
          dragX.set(withSpring(0, { duration: 300, dampingRatio: 0.85, velocity: event.velocityX }));
          dragY.set(withSpring(0, { duration: 300, dampingRatio: 0.85, velocity: event.velocityY }));
        }
      }
    },
  });

  const pinch = usePinchGesture({
    enabled: item.kind === "image",
    onActivate: (event) => {
      from.set({ zoom: zoom.get(), x: panX.get(), y: panY.get(), fx: event.focalX - width / 2, fy: event.focalY - height / 2 });
    },
    onUpdate: (event) => {
      const start = from.get();
      const scale = clamp(start.zoom * event.scale, 0.7, MAX_ZOOM);
      const ratio = scale / start.zoom;
      const fx = event.focalX - width / 2;
      const fy = event.focalY - height / 2;
      zoom.set(scale);
      panX.set(fx - (start.fx - start.x) * ratio);
      panY.set(fy - (start.fy - start.y) * ratio);
    },
    onDeactivate: () => {
      if (zoom.get() <= 1) { unzoom(); return; }
      const { x, y } = bounds(zoom.get());
      panX.set(withSpring(clamp(panX.get(), -x, x), { duration: 300, dampingRatio: 1 }));
      panY.set(withSpring(clamp(panY.get(), -y, y), { duration: 300, dampingRatio: 1 }));
    },
  });

  const doubleTap = useTapGesture({
    enabled: item.kind === "image",
    numberOfTaps: 2,
    maxDistance: 12,
    onActivate: (event) => {
      if (zoom.get() > 1.01) { unzoom(); return; }
      const { x, y } = bounds(DOUBLE_TAP_ZOOM);
      const px = event.x - width / 2;
      const py = event.y - height / 2;
      zoom.set(withSpring(DOUBLE_TAP_ZOOM, { duration: 320, dampingRatio: 1 }));
      panX.set(withSpring(clamp(px * (1 - DOUBLE_TAP_ZOOM), -x, x), { duration: 320, dampingRatio: 1 }));
      panY.set(withSpring(clamp(py * (1 - DOUBLE_TAP_ZOOM), -y, y), { duration: 320, dampingRatio: 1 }));
    },
  });
  // A video's taps are its controls'.
  const tap = useTapGesture({
    enabled: !timed,
    // A swipe is not a tap, however quick.
    maxDistance: 12,
    onActivate: () => { scheduleOnRN(toggle); },
  });
  const gesture = useSimultaneousGestures(pan, pinch, useExclusiveGestures(doubleTap, tap));

  // A new page starts unzoomed.
  useEffect(() => {
    zoom.set(1);
    panX.set(0);
    panY.set(0);
  }, [index, zoom, panX, panY]);

  const backdrop = useAnimatedStyle(() => ({
    opacity: appear.get() * (1 - Math.min(Math.abs(dragY.get()) / (height * 0.6), 0.85)),
  }));
  const strip = useAnimatedStyle(() => ({ transform: [{ translateX: pageX.get() }] }));
  const overlay = useAnimatedStyle(() => ({
    opacity: bar.get() * appear.get() * (1 - Math.min(Math.abs(dragY.get()) / 120, 1)),
  }));

  const near = [index - 1, index, index + 1].filter((at) => at >= 0 && at < count);
  return (
    <View style={styles.fill} accessibilityViewIsModal onAccessibilityEscape={dismiss}>
      <StatusBar hidden={!chrome} style="light" animated />
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.black, backdrop]} />
      <GestureDetector gesture={gesture}>
        <Animated.View collapsable={false} style={styles.fill}>
          <Animated.View style={[StyleSheet.absoluteFill, strip]}>
            {near.map((at) => (
              <Page key={`${at}:${items[at].key}`} item={items[at]} left={at * width} width={width} height={height} current={at === index} reduced={reduced}
                appear={appear} dragX={dragX} dragY={dragY} zoom={zoom} panX={panX} panY={panY} content={content} top={insets.top + BAR} bottom={insets.bottom} />
            ))}
          </Animated.View>
        </Animated.View>
      </GestureDetector>
      <Animated.View pointerEvents={chrome ? "box-none" : "none"} style={[styles.bar, { paddingTop: insets.top + 4 }, overlay]}>
        <Round icon="xmark" label="Close" onPress={dismiss} />
        <View className="min-w-0 flex-1 items-center px-2" accessible accessibilityRole={count > 1 ? "adjustable" : "header"}
          accessibilityLabel={item.name} accessibilityValue={count > 1 ? { text: `${index + 1} of ${count}` } : undefined}
          accessibilityActions={count > 1 ? [{ name: "increment" }, { name: "decrement" }] : undefined}
          onAccessibilityAction={({ nativeEvent }) => goTo(index + (nativeEvent.actionName === "increment" ? 1 : -1))}>
          <Text numberOfLines={1} ellipsizeMode="middle" className="font-t3-semibold text-[15px] text-white" style={styles.shadow}>{item.name}</Text>
          {count > 1 ? <Text testID="media-viewer-count" className="text-xs tabular-nums text-white/75" style={styles.shadow}>{index + 1} / {count}</Text> : null}
        </View>
        <ShareButton key={item.key} item={item} />
        {item.info ? <Round icon="info.circle" label="Details" onPress={() => { const info = item.info; closeMedia(); info?.(); }} /> : null}
      </Animated.View>
    </View>
  );
}

type PageProps = {
  item: MediaItem; left: number; width: number; height: number; current: boolean; reduced: boolean; top: number; bottom: number;
  appear: SharedValue<number>; dragX: SharedValue<number>; dragY: SharedValue<number>;
  zoom: SharedValue<number>; panX: SharedValue<number>; panY: SharedValue<number>; content: SharedValue<{ width: number; height: number }>;
};

function Page({ item, left, width, height, current, reduced, top, bottom, appear, dragX, dragY, zoom, panX, panY, content }: PageProps) {
  // The page in view follows a downward drag, and shrinks a little as it goes; it grows in on opening.
  const moved = useAnimatedStyle(() => {
    if (!current) return { transform: [] };
    const progress = Math.min(Math.abs(dragY.get()) / height, 1);
    const grow = reduced ? 1 : 0.94 + 0.06 * appear.get();
    return {
      opacity: reduced ? appear.get() : 1,
      transform: [{ translateX: dragX.get() }, { translateY: dragY.get() }, { scale: grow * (1 - progress * 0.3) }],
    };
  });
  const zoomed = useAnimatedStyle(() => (current ? { transform: [{ translateX: panX.get() }, { translateY: panY.get() }, { scale: zoom.get() }] } : { transform: [] }));
  return (
    <Animated.View style={[{ position: "absolute", left, top: 0, width, height }, moved]}>
      {item.kind === "image" ? (
        <Animated.View style={[styles.fill, zoomed]}>
          <ImagePage item={item} width={width} height={height} current={current} content={content} />
        </Animated.View>
      ) : item.kind === "video" || item.kind === "audio" ? (
        <View style={[styles.fill, { paddingTop: top, paddingBottom: bottom }]}>
          {/* Only the video in view has a player; a neighbour shows its first frame until it is swiped to. */}
          {current ? <VideoPage item={item} /> : <VideoStill item={item} />}
        </View>
      ) : (
        <DocumentPage item={item} />
      )}
    </Animated.View>
  );
}

function ImagePage({ item, width, height, current, content }: { item: MediaItem; width: number; height: number; current: boolean; content: SharedValue<{ width: number; height: number }> }) {
  const [ratio, setRatio] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!current) return;
    const r = ratio ?? width / height;
    content.set(r > width / height ? { width, height: width / r } : { width: height * r, height });
  }, [current, ratio, width, height, content]);
  if (failed) return <Missing icon="photo" />;
  return (
    <>
      <Picture testID="media-viewer-image" accessibilityLabel={item.name} accessibilityIgnoresInvertColors contentFit="contain" recyclingKey={item.key}
        cachePolicy={item.transient ? "none" : undefined} source={item.source} style={styles.fill}
        onLoad={({ source }) => { if (source.width > 0 && source.height > 0) setRatio(source.width / source.height); }}
        onError={() => setFailed(true)} />
      {ratio === null ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}><ActivityIndicator color="#ffffff" /></View> : null}
    </>
  );
}

function VideoPage({ item }: { item: MediaItem }) {
  // Made when the page comes into view and let go when it leaves (useVideoPlayer releases it on unmount), so swiping
  // away stops it and no player outlives its page.
  const player = useVideoPlayer({ uri: item.source.uri, headers: item.source.headers }, (made) => { made.loop = false; made.play(); });
  return (
    <VideoView testID="media-viewer-video" accessibilityLabel={item.name} player={player} nativeControls contentFit="contain" allowsPictureInPicture={false}
      fullscreenOptions={{ enable: false }} style={styles.fill} />
  );
}

function VideoStill({ item }: { item: MediaItem }) {
  const poster = usePoster(item);
  return poster?.image ? <Picture accessibilityIgnoresInvertColors contentFit="contain" source={poster.image} style={styles.fill} /> : <View style={styles.fill} />;
}

function DocumentPage({ item }: { item: MediaItem }) {
  return (
    <View testID="media-viewer-document" style={[styles.fill, styles.center]} className="gap-3 px-10">
      <SymbolView name={docSymbol(item.name)} size={64} tintColor="rgba(255,255,255,0.85)" type="monochrome" />
      <Text numberOfLines={3} className="text-center font-t3-semibold text-lg text-white">{item.name}</Text>
      {item.size ? <Text className="text-sm tabular-nums text-white/60">{bytes(item.size)}</Text> : null}
    </View>
  );
}

function Missing({ icon }: { icon: AppSymbolName }) {
  return (
    <View style={[styles.fill, styles.center]}>
      <SymbolView name={icon} size={44} tintColor="rgba(255,255,255,0.5)" type="monochrome" />
    </View>
  );
}

/** Share through the phone's share sheet, where Save Image and Save Video are; downloaded first when it isn't on the phone. */
function ShareButton({ item }: { item: MediaItem }) {
  const [busy, setBusy] = useState(false);
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => flight.current?.abort(), []);
  const share = () => {
    if (busy) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    void (async () => {
      const uri = await item.local(controller.signal);
      if (!(await Sharing.isAvailableAsync())) throw new Error("This phone can't share files.");
      // The sheet answers only once it closes; the button is free again as it goes up.
      const shown = Sharing.shareAsync(uri, { dialogTitle: item.name, mimeType: item.contentType.split(";")[0] });
      if (!controller.signal.aborted) setBusy(false);
      await shown;
    })().catch((cause: unknown) => {
      if (!controller.signal.aborted) Alert.alert(`Couldn't share ${item.name}`, errorText(cause));
    }).finally(() => {
      if (flight.current === controller) flight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    });
  };
  return <Round icon="square.and.arrow.up" label="Share" busy={busy} onPress={share} />;
}

function Round({ icon, label, onPress, busy = false }: { icon: AppSymbolName; label: string; onPress: () => void; busy?: boolean }) {
  return (
    <Pressable testID={`media-viewer-${label.toLowerCase()}`} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ busy }} onPress={onPress} hitSlop={6}
      className="size-11 items-center justify-center rounded-full bg-black/40 active:opacity-60">
      {busy ? <ActivityIndicator color="#ffffff" /> : <SymbolView name={icon} size={icon === "xmark" ? 17 : 19} weight="semibold" tintColor="#ffffff" type="monochrome" style={icon === "square.and.arrow.up" ? { marginTop: -2 } : undefined} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  black: { backgroundColor: "#000000" },
  center: { alignItems: "center", justifyContent: "center" },
  bar: { position: "absolute", left: 0, right: 0, top: 0, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12 },
  shadow: Platform.select({ default: { textShadowColor: "rgba(0,0,0,0.6)", textShadowRadius: 6, textShadowOffset: { width: 0, height: 1 } } }),
});
