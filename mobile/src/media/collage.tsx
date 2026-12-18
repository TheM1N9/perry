/**
 * A message's files as a messaging app shows them: its photos and videos as one collage (one large, two side by side,
 * three or four in a square, past four the fourth saying how many more), a tap opening the viewer there; a sound as a
 * small player in place; any other file as a chip, opened in the phone's own preview (Quick Look on an iPhone) and,
 * where the phone has none, in the viewer with Share.
 */
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { memo, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, View } from "react-native";
import { errorText } from "@/lib/format";
import { openFile } from "~/library/files";
import { SymbolView, type AppSymbolName } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { cn } from "~/t3/lib/cn";
import { Picture } from "~/ui/picture";
import { clock, openMedia, type MediaItem } from "./media";
import { usePoster } from "./poster";

const GAP = 2;
const RADIUS = 16;
/** Past this many, the last tile says how many more. */
const SHOWN = 4;

/** Where each tile goes in a collage `width` wide, and how tall the collage is. */
function layout(count: number, width: number): { height: number; tiles: Array<{ left: number; top: number; width: number; height: number }> } {
  const half = (width - GAP) / 2;
  if (count === 1) return { height: Math.round(width * 0.75), tiles: [{ left: 0, top: 0, width, height: Math.round(width * 0.75) }] };
  if (count === 2) {
    const height = Math.round(width * 0.62);
    return { height, tiles: [{ left: 0, top: 0, width: half, height }, { left: half + GAP, top: 0, width: half, height }] };
  }
  const cell = { width: half, height: half };
  if (count === 3) {
    return { height: width, tiles: [{ left: 0, top: 0, width: half, height: width }, { left: half + GAP, top: 0, ...cell }, { left: half + GAP, top: half + GAP, ...cell }] };
  }
  return { height: width, tiles: [{ left: 0, top: 0, ...cell }, { left: half + GAP, top: 0, ...cell }, { left: 0, top: half + GAP, ...cell }, { left: half + GAP, top: half + GAP, ...cell }] };
}

/** `onOpen`: where a tap opens the viewer; by default on these items, at the one tapped. */
export const Collage = memo(function Collage({ items, width, align = "start", onOpen }: { items: MediaItem[]; width: number; align?: "start" | "end"; onOpen?: (item: MediaItem, index: number) => void }) {
  if (!items.length) return null;
  const { height, tiles } = layout(Math.min(items.length, SHOWN), width);
  const more = items.length > SHOWN ? items.length - SHOWN + 1 : 0;
  return (
    <View testID="media-collage" className={cn("overflow-hidden border-continuous bg-subtle", align === "end" ? "self-end" : "self-start")}
      style={{ width, height, borderRadius: RADIUS }}>
      {tiles.map((frame, index) => (
        <Tile key={items[index].key} item={items[index]} style={{ position: "absolute", ...frame }} more={index === SHOWN - 1 ? more : 0}
          onPress={() => (onOpen ? onOpen(items[index], index) : openMedia(items, index))} />
      ))}
    </View>
  );
});

function Tile({ item, style, more, onPress }: { item: MediaItem; style: object; more: number; onPress: () => void }) {
  const video = item.kind === "video";
  const poster = usePoster(item);
  const label = more ? `${more} more` : video ? `${item.name}, video${poster?.duration ? `, ${clock(poster.duration)}` : ""}` : item.name;
  return (
    <Pressable testID="media-tile" accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={style} className="overflow-hidden bg-subtle active:opacity-80">
      {video ? (
        poster?.image ? <Picture accessibilityIgnoresInvertColors contentFit="cover" source={poster.image} style={{ width: "100%", height: "100%" }} />
          : <View className="h-full w-full bg-neutral-800" />
      ) : (
        <Picture accessibilityIgnoresInvertColors contentFit="cover" recyclingKey={item.key} cachePolicy={item.transient ? "none" : undefined}
          source={item.source} style={{ width: "100%", height: "100%" }} />
      )}
      {video && !more ? (
        <>
          <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
            <View className="size-11 items-center justify-center rounded-full bg-black/45">
              <SymbolView name={"play.fill"} size={20} tintColor="#ffffff" type="monochrome" style={{ marginLeft: 2 }} />
            </View>
          </View>
          {poster?.duration ? (
            <View pointerEvents="none" className="absolute bottom-1.5 right-1.5 rounded-full bg-black/55 px-1.5 py-0.5">
              <Text className="font-t3-medium text-[11px] tabular-nums text-white">{clock(poster.duration)}</Text>
            </View>
          ) : null}
        </>
      ) : null}
      {more ? (
        <View pointerEvents="none" className="absolute inset-0 items-center justify-center bg-black/50">
          <Text className="font-t3-semibold text-2xl tabular-nums text-white">+{more}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** A sound: a play button and its time, played in place. The player is made on the first tap, and goes with the row. */
export function AudioChip({ item, label, mine }: { item: MediaItem; label?: string; mine: boolean }) {
  const [armed, setArmed] = useState(false);
  const name = label ?? item.name;
  if (!armed) {
    return (
      <Shell mine={mine}>
        <PlayButton playing={false} label={`Play ${name}`} onPress={() => setArmed(true)} />
        <Text numberOfLines={1} ellipsizeMode="middle" className="shrink text-sm text-foreground">{name}</Text>
      </Shell>
    );
  }
  return <PlayingAudio item={item} name={name} mine={mine} />;
}

function PlayingAudio({ item, name, mine }: { item: MediaItem; name: string; mine: boolean }) {
  const player = useAudioPlayer({ uri: item.source.uri, headers: item.source.headers }, { updateInterval: 250 });
  const status = useAudioPlayerStatus(player);
  // Heard with the ring switch off too, as a video is; it starts at once, as the tap asked.
  useEffect(() => {
    let current = true;
    void setAudioModeAsync({ playsInSilentMode: true }).catch(() => {}).then(() => { if (current) player.play(); });
    return () => { current = false; };
  }, [player]);
  useEffect(() => {
    if (status.didJustFinish) { player.pause(); void player.seekTo(0); }
  }, [status.didJustFinish, player]);
  const progress = status.duration > 0 ? Math.min(1, status.currentTime / status.duration) : 0;
  return (
    <Shell mine={mine}>
      <PlayButton playing={status.playing} label={`${status.playing ? "Pause" : "Play"} ${name}`} onPress={() => (status.playing ? player.pause() : player.play())} />
      <View className="min-w-0 flex-1 gap-1">
        <Text numberOfLines={1} ellipsizeMode="middle" className="text-sm text-foreground">{name}</Text>
        <View className="h-[3px] overflow-hidden rounded-full bg-foreground/15">
          <View className="h-full rounded-full bg-foreground" style={{ width: `${progress * 100}%` }} />
        </View>
      </View>
      <Text className="text-xs tabular-nums text-foreground-muted">{status.isLoaded && status.duration > 0 ? clock(status.playing || status.currentTime > 0 ? status.duration - status.currentTime : status.duration) : "–:––"}</Text>
    </Shell>
  );
}

function PlayButton({ playing, label, onPress }: { playing: boolean; label: string; onPress: () => void }) {
  return (
    <Pressable testID="audio-play" accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={8}
      className="size-8 items-center justify-center rounded-full bg-foreground active:opacity-70">
      <SymbolView name={playing ? "pause.fill" : "play.fill"}
        size={13} tintColorClassName="accent-screen" type="monochrome" style={playing ? undefined : { marginLeft: 1 }} />
    </Pressable>
  );
}

function Shell({ mine, children }: { mine: boolean; children: React.ReactNode }) {
  return (
    <View className={cn("min-h-11 w-[240px] max-w-full flex-row items-center gap-2.5 rounded-[14px] px-2.5 py-2", mine ? "self-end bg-user-bubble-foreground/10" : "self-start bg-subtle")}>
      {children}
    </View>
  );
}

const DOC_SYMBOL: Array<[RegExp, AppSymbolName]> = [
  [/\.(zip|tar|gz|tgz|7z|rar)$/i, "archivebox"],
  [/\.(pdf|docx?|pages|md|txt|rtf|csv|xlsx?|numbers|key|pptx?)$/i, "doc.text"],
];
export const docSymbol = (name: string): AppSymbolName => DOC_SYMBOL.find(([test]) => test.test(name))?.[1] ?? "doc";

/** Opens a file in the phone's own preview (Quick Look on an iPhone), or where it has none, in the viewer with Share. */
export function openDocument(item: MediaItem, signal: AbortSignal): Promise<void> {
  return item.local(signal)
    .then((uri) => openFile(uri, { id: item.key, name: item.name, contentType: item.contentType }))
    .then((opened) => { if (!opened && !signal.aborted) openMedia([item], 0); })
    .catch((cause: unknown) => { if (!signal.aborted) Alert.alert(`Couldn't open ${item.name}`, errorText(cause)); });
}

/** Any other file: its kind and name. A tap opens it in the phone's own preview, or in the viewer with Share. */
export function DocChip({ item, mine }: { item: MediaItem; mine: boolean }) {
  const [busy, setBusy] = useState(false);
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => flight.current?.abort(), []);
  const open = () => {
    if (busy) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    void openDocument(item, controller.signal)
      .finally(() => {
        if (flight.current === controller) flight.current = null;
        if (!controller.signal.aborted) setBusy(false);
      });
  };
  return (
    <Pressable testID="media-doc" accessibilityRole="button" accessibilityLabel={item.name} accessibilityState={{ busy }} onPress={open}
      className={cn("min-h-11 max-w-[260px] flex-row items-center gap-2 rounded-[14px] px-3 py-2 active:opacity-70", mine ? "self-end bg-user-bubble-foreground/10" : "self-start bg-subtle")}>
      <View className="size-5 items-center justify-center">
        {busy ? <ActivityIndicator size="small" /> : <SymbolView name={docSymbol(item.name)} size={17} tintColorClassName="accent-icon" type="monochrome" />}
      </View>
      <Text numberOfLines={1} ellipsizeMode="middle" className="shrink text-sm text-foreground">{item.name}</Text>
    </Pressable>
  );
}

/** A file deleted since: its name, struck through. */
export function RemovedChip({ name, mine }: { name: string; mine: boolean }) {
  return (
    <View accessible accessibilityLabel={`${name}, deleted`} className={cn("min-h-9 max-w-[260px] flex-row items-center gap-2 rounded-[14px] px-3 py-1.5 opacity-70", mine ? "self-end bg-user-bubble-foreground/10" : "self-start bg-subtle")}>
      <SymbolView name="trash" size={13} tintColorClassName="accent-icon-muted" type="monochrome" />
      <Text numberOfLines={1} ellipsizeMode="middle" className="shrink text-sm text-foreground-muted line-through">{name}</Text>
    </View>
  );
}
