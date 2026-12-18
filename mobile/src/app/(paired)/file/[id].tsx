/**
 * One file of the Library, as the desktop's item page shows it (components/dashboard/screens/library.tsx,
 * LibraryItemScreen): a photo or video large, a tap opening it in the full-screen viewer (src/media/viewer.tsx); a sound
 * playing in place; any other file opened with a tap in the phone's own viewer (Quick Look on an iPhone, the app that
 * opens it on Android). Then Share and Delete, as icons, and its size, when it came, who made it and the chat it came
 * from, which opens. Delete asks first, in the desktop's words.
 *
 * A file is downloaded to open or share it (src/library/files.ts), and the download stops if the page closes first.
 * Offline, the page shows what the kept list knows, and a file not yet on the phone says it needs Perry.
 */
import { router, Stack, useIsFocused, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { useAction, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { LibraryDetail, LibraryItem } from "@/convex/library";
import { BY, HOW, KINDS } from "@/convex/lib/library";
import { bytes, errorText, fullDate } from "@/lib/format";
import { useAsk } from "~/board/ask";
import { readKeptFiles } from "~/library/cache";
import { fetchFile, forgetFile, keptFile, openFile, OPENS_FILES, shareFile, type Server } from "~/library/files";
import { fromLabel, sourceChat } from "~/library/list";
import { sayLibrary } from "~/library/notice";
import { Thumb } from "~/library/rows";
import { usePerry } from "~/perry/provider";
import { SymbolView, type AppSymbolName } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { AudioChip } from "~/media/collage";
import { kindOf, libraryItem, openMedia } from "~/media/media";
import { Picture as ExpoPicture } from "~/ui/picture";
import { MOBILE_SHAPE } from "~/t3/lib/designTokens";
import { ConnectionBanner, Empty } from "~/ui";
import { useSteady } from "~/ui/steady";

export { ScreenError as ErrorBoundary } from "~/ui";

/** What it is, in one word: "Image", "Document", "Video", "Audio". */
const noun = (item: Pick<LibraryItem, "kind" | "contentType" | "name">) => {
  const kind = kindOf(item.contentType, item.name);
  return kind === "video" ? "Video" : kind === "audio" ? "Audio" : KINDS[item.kind].replace(/s$/, "").replace("Audio and video", "Audio or video");
};

type Shown = LibraryItem & Partial<Pick<LibraryDetail, "path" | "deletes">>;

export default function FilePage() {
  const { id = "" } = useLocalSearchParams<{ id: string }>();
  const { session, connection } = usePerry();
  const { key, url, serverId } = session!.server;
  const server = useMemo<Server>(() => ({ url, key }), [url, key]);
  const offline = connection.status !== "online";
  const detail = useOptionalQuery(api.library.get, { key, id });
  // Offline, or until Perry answers: what the kept list knows of it.
  const [kept, setKept] = useState<LibraryItem | null | undefined>(undefined);
  useEffect(() => {
    let current = true;
    void readKeptFiles(serverId).then((items) => { if (current) setKept(items?.find((item) => item.id === id) ?? null); });
    return () => { current = false; };
  }, [serverId, id]);
  // Perry's answer; until then the kept copy paints at once; gone only once Perry says so, or offline with no copy.
  const item: Shown | null | undefined = detail.value !== undefined ? detail.value : kept ? kept : kept === null && (offline || detail.unavailable) ? null : undefined;
  // Whether this page is the one showing: a delete that ends after the owner left it (its chat opened, or back) must
  // not go back from another screen. Kept here, not in the file's view, which Perry's answer that the file is gone
  // replaces before the delete itself has answered.
  const focused = useIsFocused();
  const here = useRef(focused);
  useEffect(() => { here.current = focused; }, [focused]);
  useEffect(() => () => { here.current = false; }, []);

  return (
    <View className="flex-1 bg-screen">
      <Stack.Screen options={{ title: item ? noun(item) : "" }} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="w-full max-w-[640px] self-center gap-5 px-4 pb-12 pt-3">
        <ConnectionBanner />
        {/* Not in the kept list and not come yet: the page's frame, and the file in it as soon as Perry answers. */}
        {item === undefined ? null
          : item === null ? <Empty title="This file isn't here" message={offline ? "Can't reach Perry, and this file isn't in the list kept on this phone." : "It may have been deleted."} />
            : <FileView key={item.id} item={item} live={detail.value != null} server={server} offline={offline} here={here} />}
      </ScrollView>
    </View>
  );
}

function FileView({ item, live, server, offline, here }: { item: Shown; live: boolean; server: Server; offline: boolean; here: RefObject<boolean> }) {
  const { key } = server;
  const chat = sourceChat(item);
  const remove = useAction(api.library.remove);
  const [ask, sheet] = useAsk();
  const [busy, setBusy] = useState<"open" | "share" | "delete" | null>(null);
  const [said, setSaid] = useState<{ tone: "quiet" | "error"; text: string } | null>(null);
  const working = useSteady(busy === "open" || busy === "share");
  // A download under way stops when the page closes.
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => flight.current?.abort(), []);
  const onPhone = keptFile(item.id) !== null;
  const reachable = !offline || onPhone;

  const kind = kindOf(item.contentType, item.name);
  const media = useMemo(() => libraryItem(server, item), [server, item]);

  const run = (what: "open" | "share") => {
    if (busy) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(what);
    setSaid(null);
    const file = { id: item.id, name: item.name, contentType: item.contentType };
    // Share is done once the share sheet is up: the sheet is the answer, and Open and Delete wait no longer for it.
    const job = what === "share" ? shareFile(server, file, controller.signal, () => { if (!controller.signal.aborted) setBusy(null); })
      : fetchFile(server, file, controller.signal).then((uri) => openFile(uri, file)).then((opened) => {
        if (!opened) setSaid({ tone: "quiet", text: "No preview for this file on this phone." });
      });
    void job.catch((cause: unknown) => {
      if (!controller.signal.aborted) setSaid({ tone: "error", text: `Couldn't ${what} it: ${errorText(cause)}` });
    }).finally(() => {
      if (flight.current === controller) flight.current = null;
      if (!controller.signal.aborted) setBusy(null);
    });
  };

  const askDelete = () => ask({
    title: `Delete ${item.name}?`,
    message: item.deletes === false ? "It leaves the Library and its chat says it was removed. The file stays where it is." : "It's deleted from your computer, and its chat says it was removed.",
    choice: { label: "Delete", destructive: true },
    onChoose: () => {
      setBusy("delete");
      setSaid(null);
      remove({ key, id: item.id }).then((done) => {
        forgetFile(item.id);
        // Perry couldn't delete it from the computer (open elsewhere), or it was never Perry's to delete: said so.
        if (done.kept) sayLibrary("Removed from the Library. The file is still on your computer.");
        if (here.current) router.back();
      }, (cause: unknown) => {
        setSaid({ tone: "error", text: `Couldn't delete it: ${errorText(cause)}` });
        setBusy(null);
      });
    },
  });

  const folder = item.path ? item.path.replace(/[\\/][^\\/]*$/, "") : "";
  const viewable = kind === "image" || kind === "video";
  return (
    <>
      <Text testID="library-file-name" selectable className="font-t3-bold text-2xl text-foreground">{item.name}</Text>
      <View testID="library-preview">
        {kind === "audio" ? <AudioChip item={media} mine={false} />
          : (
            <Pressable accessibilityRole="button" accessibilityLabel={viewable ? item.name : `Open ${item.name}`} accessibilityState={{ disabled: !viewable && (!reachable || !OPENS_FILES), busy: busy === "open" }}
              disabled={!viewable && (!reachable || !OPENS_FILES || busy !== null)}
              onPress={() => (viewable ? openMedia([media], 0) : run("open"))}
              className="aspect-[4/3] w-full overflow-hidden border-continuous bg-grouped-card active:opacity-80" style={{ borderRadius: MOBILE_SHAPE.group.ios }}>
              {kind === "image" ? <Shot key={reachable ? "reachable" : "away"} item={item} source={media.source} /> : <Thumb item={item} server={server} large />}
              {working && busy === "open" ? <View pointerEvents="none" className="absolute inset-0 items-center justify-center bg-black/20"><ActivityIndicator /></View> : null}
              {!reachable ? (
                <View pointerEvents="none" accessible accessibilityLabel="Needs Perry" className="absolute right-2 top-2 size-8 items-center justify-center rounded-full bg-black/45">
                  <SymbolView name="wifi.slash" size={14} tintColor="#ffffff" type="monochrome" />
                </View>
              ) : null}
            </Pressable>
          )}
      </View>
      <View className="flex-row gap-3">
        <Action testID="library-file-share" icon="square.and.arrow.up" label="Share" busy={busy === "share" && working} disabled={!reachable || busy !== null} onPress={() => run("share")} />
        <Action testID="library-file-delete" icon="trash" label="Delete" danger busy={busy === "delete"} disabled={offline || !live || busy !== null} onPress={askDelete} />
      </View>
      {said ? <Text accessibilityRole={said.tone === "error" ? "alert" : undefined} accessibilityLiveRegion="polite" className={`text-sm ${said.tone === "error" ? "text-danger-foreground" : "text-foreground-muted"}`}>{said.text}</Text> : null}
      {/* T3's grouped list: a label and its value on each row, a hairline between them. */}
      <View accessibilityLabel="Details" className="overflow-hidden border-continuous bg-grouped-card" style={{ borderRadius: MOBILE_SHAPE.group.ios }}>
        <Fact first label="Size" value={`${bytes(item.size)} · ${noun(item)}`} />
        <Fact label="Added" value={fullDate(item.createdAt)} />
        <Fact label="By" value={`${BY[item.by]} · ${HOW[item.how]}`} />
        {chat ? (
          <>
          <View className="ml-4 h-px bg-border-subtle" />
          <Pressable testID="library-file-source" accessibilityRole="link" accessibilityLabel={`Chat: ${item.source.label}`} accessibilityHint="Opens the chat"
            onPress={() => router.push({ pathname: "/chat/[id]", params: { id: chat, from: "library" } })}
            className="min-h-[52px] flex-row items-center gap-3 px-4 py-3.5 active:bg-row-hover">
            <Text className="w-[76px] text-base text-foreground-muted">Chat</Text>
            <Text numberOfLines={2} className="min-w-0 flex-1 text-base text-foreground">{item.source.label}</Text>
            <SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon-subtle" type="monochrome" weight="semibold" />
          </Pressable>
          </>
        ) : <Fact testID="library-file-source" label="From" value={fromLabel(item)} />}
        {item.project ? <Fact label="Project" value={item.project.name} /> : null}
        {folder ? <Fact label="Saved in" value={folder} mono /> : null}
      </View>
      {sheet}
    </>
  );
}

/** A round icon button, its name for a screen reader only. */
function Action({ icon, label, onPress, disabled, busy, danger = false, testID }: { icon: AppSymbolName; label: string; onPress: () => void; disabled: boolean; busy: boolean; danger?: boolean; testID: string }) {
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, busy }} disabled={disabled} onPress={onPress}
      className={`size-12 items-center justify-center rounded-full active:opacity-70 ${danger ? "bg-danger/10" : "bg-grouped-card"}`} style={{ opacity: disabled && !busy ? 0.45 : 1 }}>
      {busy ? <ActivityIndicator /> : <SymbolView name={icon} size={20} tintColorClassName={danger ? "accent-danger-foreground" : "accent-icon"} type="monochrome" weight="medium" style={icon === "square.and.arrow.up" ? { marginTop: -2 } : undefined} />}
    </Pressable>
  );
}

function Fact({ label, value, first = false, mono = false, testID }: { label: string; value: string; first?: boolean; mono?: boolean; testID?: string }) {
  return (
    <>
    {first ? null : <View className="ml-4 h-px bg-border-subtle" />}
    <View testID={testID} accessible accessibilityLabel={`${label}: ${value}`} className="min-h-[52px] flex-row items-start gap-3 px-4 py-3.5">
      <Text className="w-[76px] text-base text-foreground-muted">{label}</Text>
      <Text selectable className={`min-w-0 flex-1 text-base text-foreground ${mono ? "font-mono text-xs" : ""}`}>{value}</Text>
    </View>
    </>
  );
}

/** The picture, filling its frame; the phone's copy when it has one (it shows offline), else from Perry. */
function Shot({ item, source }: { item: Shown; source: { uri: string; headers?: Record<string, string> } }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <View className="h-full w-full items-center justify-center">
        <SymbolView name="photo" size={32} tintColorClassName="accent-icon-muted" type="monochrome" />
      </View>
    );
  }
  return (
    <ExpoPicture testID="library-picture" accessibilityLabel={item.name} accessibilityIgnoresInvertColors contentFit="cover" recyclingKey={item.id}
      source={source} onError={() => setFailed(true)} style={{ width: "100%", height: "100%" }} />
  );
}
