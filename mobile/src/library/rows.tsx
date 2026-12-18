/**
 * The Library tab's parts: a group's heading, a file's tile (its picture for an image, else an icon with the end of
 * its name, then its name and date, with a sparkle when Perry made it, as the desktop's gallery shows it), and a
 * meeting's row (its time, title and first words, then its length or how its write-up stands, as the desktop's list).
 */
import { memo, useState } from "react";
import { Pressable, View } from "react-native";
import type { LibraryItem } from "@/convex/library";
import type { LibraryKind } from "@/convex/lib/library";
import type { MeetingSummary } from "@/convex/meetings";
import { SymbolView, type AppSymbolName } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { usePerry } from "~/perry/provider";
import { Picture } from "~/ui/picture";
import { cn } from "~/t3/lib/cn";
import { clock, kindOf } from "~/media/media";
import { docSymbol } from "~/media/collage";
import { usePoster } from "~/media/poster";
import { imageSource, keptFile, type Server } from "./files";
import { extension, fileDate, lengthOf, MEETING_STATUS, timeOf } from "./list";

/** A group's name and how many are in it. */
export function GroupHeader({ title, count }: { title: string; count: number }) {
  return (
    <View accessible accessibilityRole="header" accessibilityLabel={`${title}, ${count}`} className="flex-row items-center gap-2 px-2 pb-2 pt-5">
      <Text textRole="footnote" className="font-t3-medium text-foreground-muted">{title}</Text>
      <Text textRole="footnote" className="tabular-nums text-foreground-tertiary">{count}</Text>
    </View>
  );
}

const KIND_SYMBOL: Record<LibraryKind, AppSymbolName> = { image: "photo", document: "doc.text", media: "play", other: "doc" };
/** What a screen reader calls a file it can't show, after its extension: "PDF document", not the symbol's own name. */
const KIND_WORD: Record<LibraryKind, string> = { image: "image", document: "document", media: "audio or video", other: "file" };

/** What a tile shows of a file: the picture itself, or its kind and the end of its name. */
export function Thumb({ item, server, large = false }: { item: Pick<LibraryItem, "id" | "name" | "kind" | "contentType">; server: Server; large?: boolean }) {
  const online = usePerry().connection.status === "online";
  // A kept copy that won't load (the system cleared it) falls back to Perry; one from Perry that failed is tried
  // again when Perry is back.
  const [keptFailed, setKeptFailed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [wasOnline, setWasOnline] = useState(online);
  if (wasOnline !== online) {
    setWasOnline(online);
    if (online) setFailed(false);
  }
  if (kindOf(item.contentType, item.name) === "video") return <VideoThumb item={item} server={server} large={large} />;
  const picture = item.kind === "image" && item.contentType !== "image/svg+xml" && !failed;
  if (picture) {
    // The copy on the phone when there is one (viewed or shared before), which shows offline too; else from Perry.
    const kept = keptFailed ? null : keptFile(item.id);
    return (
      // Decoded at the tile's size and kept on disk (expo-image). One that can't load (offline and not on the phone,
      // or in a browser) shows its kind instead.
      <Picture key={kept ? "kept" : "perry"} accessibilityIgnoresInvertColors contentFit="cover" recyclingKey={kept ?? item.id}
        onError={() => { if (kept) setKeptFailed(true); else setFailed(true); }}
        source={kept ? { uri: kept } : imageSource(server, item.id)} style={{ width: "100%", height: "100%" }} />
    );
  }
  const ext = extension(item.name);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={ext ? `${ext} ${KIND_WORD[item.kind]}` : KIND_WORD[item.kind]} className="h-full w-full items-center justify-center gap-1">
      <SymbolView name={item.kind === "image" || item.kind === "media" ? KIND_SYMBOL[item.kind] : docSymbol(item.name)} size={large ? 40 : 24} tintColorClassName="accent-icon-muted" type="monochrome" />
      {ext ? <Text className={cn("font-t3-medium tracking-wide text-foreground-muted", large ? "text-sm" : "text-[11px]")}>{ext}</Text> : null}
    </View>
  );
}

/** A video's first frame, with a play mark; until it is read (or when it can't be), a play mark alone. */
function VideoThumb({ item, server, large }: { item: Pick<LibraryItem, "id" | "name" | "contentType">; server: Server; large: boolean }) {
  const kept = keptFile(item.id);
  const poster = usePoster({ key: `library-${item.id}`, kind: "video", source: kept ? { uri: kept } : imageSource(server, item.id) });
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={poster?.duration ? `video, ${clock(poster.duration)}` : "video"} className="h-full w-full bg-neutral-800">
      {poster?.image ? <Picture accessibilityIgnoresInvertColors contentFit="cover" source={poster.image} style={{ width: "100%", height: "100%" }} /> : null}
      <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
        <View className={cn("items-center justify-center rounded-full bg-black/45", large ? "size-14" : "size-9")}>
          <SymbolView name="play.fill" size={large ? 24 : 15} tintColor="#ffffff" type="monochrome" style={{ marginLeft: 2 }} />
        </View>
      </View>
      {poster?.duration ? (
        <View pointerEvents="none" className="absolute bottom-1.5 right-1.5 rounded-full bg-black/55 px-1.5 py-0.5">
          <Text className="font-t3-medium text-[11px] tabular-nums text-white">{clock(poster.duration)}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** One file in the grid: a tap opens a photo or video in the viewer, anything else on its page. */
export const FileTile = memo(function FileTile({ item, server, now, width, onOpen }: {
  item: LibraryItem; server: Server; now: number; width: number; onOpen: (item: LibraryItem) => void;
}) {
  const date = fileDate(item.createdAt, now);
  return (
    <Pressable testID="library-file" accessibilityRole="button" accessibilityLabel={`${item.name}, ${item.by === "perry" ? "made by Perry, " : ""}${date}`}
      onPress={() => onOpen(item)} style={{ width }} className="gap-1.5 active:opacity-70">
      <View className="aspect-square overflow-hidden border-continuous rounded-[18px] bg-grouped-card">
        <Thumb item={item} server={server} />
      </View>
      <View className="gap-0.5 px-0.5">
        {/* Cut in the middle, so the end of the name (its kind) still shows. */}
        <Text numberOfLines={1} ellipsizeMode="middle" className="font-t3-medium text-sm text-foreground">{item.name}</Text>
        <View className="flex-row items-center gap-1">
          {item.by === "perry" ? <SymbolView name="sparkles" size={11} tintColorClassName="accent-primary-text" type="monochrome" /> : null}
          <Text numberOfLines={1} className="text-xs tabular-nums text-foreground-muted">{date}</Text>
        </View>
      </View>
    </Pressable>
  );
});

/** One meeting in its day: its time, title and first words, then its length or how its write-up stands. */
export const MeetingRow = memo(function MeetingRow({ meeting, first, onOpen }: { meeting: MeetingSummary; first: boolean; onOpen: (meeting: MeetingSummary) => void }) {
  const status = MEETING_STATUS[meeting.status];
  const length = meeting.endedAt !== undefined ? lengthOf(meeting.endedAt - meeting.startedAt) : null;
  const time = timeOf(meeting.startedAt);
  return (
    <>
    {first ? null : <View className="bg-grouped-card"><View className="ml-4 h-px bg-border-subtle" /></View>}
    <Pressable testID="library-meeting" accessibilityRole="button"
      accessibilityLabel={[meeting.title, time, status ?? length].filter(Boolean).join(", ")}
      onPress={() => onOpen(meeting)}
      className="min-h-16 flex-row items-start gap-3 bg-grouped-card px-4 py-3.5 active:bg-row-hover">
      <Text className="w-[62px] pt-0.5 text-sm tabular-nums text-foreground-muted">{time}</Text>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text numberOfLines={2} className="font-t3-medium text-base text-foreground">{meeting.title}</Text>
        {meeting.preview ? <Text numberOfLines={1} className="text-sm text-foreground-tertiary">{meeting.preview}</Text> : null}
      </View>
      {status ? (
        <Text className={cn("pt-0.5 text-sm", meeting.status === "failed" ? "font-t3-medium text-warning-foreground" : "text-primary-text")}>{status}</Text>
      ) : length ? <Text className="pt-0.5 text-sm tabular-nums text-foreground-muted">{length}</Text> : null}
    </Pressable>
    </>
  );
});
