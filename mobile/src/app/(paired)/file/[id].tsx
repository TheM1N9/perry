/**
 * One file of the Library, as the desktop's item page shows it (components/dashboard/screens/library.tsx,
 * LibraryItemScreen): a picture full width (pinch to zoom on an iPhone), any other file opened in the phone's own
 * viewer (Quick Look on an iPhone, the app that opens it on Android), then its size, when it came, who made it and the
 * chat it came from, which opens. Share sends it through the share sheet; Delete asks first, in the desktop's words.
 *
 * A file is downloaded to open or share it (src/library/files.ts), and the download stops if the page closes first.
 * Offline, the page shows what the kept list knows, and a file not yet on the phone says it needs Perry.
 */
import { router, Stack, useIsFocused, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Image, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useAction, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { LibraryDetail, LibraryItem } from "@/convex/library";
import { BY, HOW, KINDS, previewOf } from "@/convex/lib/library";
import { bytes, errorText, fullDate } from "@/lib/format";
import { useAsk } from "~/board/ask";
import { readKeptFiles } from "~/library/cache";
import { fetchFile, forgetFile, keptFile, openFile, OPENS_FILES, shareFile, type Server } from "~/library/files";
import { fromLabel, sourceChat } from "~/library/list";
import { sayLibrary } from "~/library/notice";
import { Thumb } from "~/library/rows";
import { usePerry } from "~/perry/provider";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { Button } from "~/t3/components/ui/Button";
import { MOBILE_SHAPE } from "~/t3/lib/designTokens";
import { ConnectionBanner, Empty } from "~/ui";
import { useSteady } from "~/ui/steady";

export { ScreenError as ErrorBoundary } from "~/ui";

/** What it is, in one word: "Image", "Document", "Audio or video". */
const noun = (item: Pick<LibraryItem, "kind">) => KINDS[item.kind].replace(/s$/, "").replace("Audio and video", "Audio or video");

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
  const preview = previewOf(item.contentType, item.name);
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
  // The page's own width, which the picture fills as the details card does.
  const [width, setWidth] = useState<number | null>(null);
  const reachable = !offline || onPhone;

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
        if (!opened) setSaid({ tone: "quiet", text: "No app on this phone opens this kind of file. Share it to save it or send it on." });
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
  return (
    <>
      <Text testID="library-file-name" selectable className="font-t3-bold text-2xl text-foreground">{item.name}</Text>
      <View testID="library-preview" accessibilityLabel={preview === "image" ? item.name : undefined} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
        {preview === "image" ? <Picture item={item} server={server} offline={offline} width={width} />
          : (
            <View className="h-44 overflow-hidden border-continuous bg-grouped-card" style={{ borderRadius: MOBILE_SHAPE.group.ios }}>
              <Thumb item={item} server={server} large />
            </View>
          )}
      </View>
      {!reachable ? <Text className="text-sm text-foreground-muted">This file isn't on this phone yet. It needs Perry to open or share it.</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        {preview !== "image" && OPENS_FILES ? <Button label="Open" loading={busy === "open"} tone="primary" disabled={!reachable || busy !== null} onPress={() => run("open")} /> : null}
        <Button label="Share" loading={busy === "share"} tone={preview === "image" || !OPENS_FILES ? "primary" : "outline"} disabled={!reachable || busy !== null} onPress={() => run("share")} />
        <Button label="Delete" loading={busy === "delete"} tone="danger" disabled={offline || !live || busy !== null} onPress={askDelete} />
      </View>
      {/* Share from the phone's own copy needs no word: the share sheet is the answer. */}
      {working && (!onPhone || busy === "open") ? <Text accessibilityLiveRegion="polite" className="text-sm text-foreground-muted">{onPhone ? "Opening the file…" : "Getting the file from Perry…"}</Text> : null}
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

/**
 * The picture, full width; on an iPhone the scroll view pinches to zoom, on Android it shows as it is. It is
 * downloaded as Open and Share do (src/library/files.ts), so a picture viewed once shows offline later, within the
 * download cache's cap; one already on the phone shows at once. In a browser it is fetched with the phone's key,
 * which React Native Web's Image can't send.
 */
function Picture({ item, server, offline, width }: { item: Shown; server: Server; offline: boolean; width: number | null }) {
  const { width: screen } = useWindowDimensions();
  // Until the page is measured, the screen less the page's sides (px-4, at Perry's 14-point rem).
  const side = width ?? Math.min(screen, 640) - 28;
  const [shown, setShown] = useState<string | null>(() => keptFile(item.id));
  const [failed, setFailed] = useState(false);
  // A copy that won't load (the system cleared it) is fetched once more, which downloads it again.
  const refetched = useRef(false);
  // Perry back: a picture that failed is tried again.
  useEffect(() => { if (!offline) setFailed(false); }, [offline]);
  useEffect(() => {
    if (shown || offline || failed) return;
    const controller = new AbortController();
    fetchFile(server, { id: item.id, name: item.name, contentType: item.contentType }, controller.signal)
      .then(setShown, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [server, item.id, item.name, item.contentType, offline, shown, failed]);
  const source = shown ? { uri: shown } : null;
  if (failed || !source) {
    return (
      <View className="items-center justify-center gap-2 border-continuous bg-grouped-card px-6" style={{ height: side * 0.75, borderRadius: MOBILE_SHAPE.group.ios }}>
        <SymbolView name="photo" size={32} tintColorClassName="accent-icon-muted" type="monochrome" />
        {/* While it comes, its place and a picture's mark, with nothing to read. */}
        {failed || offline ? <Text className="text-center text-sm text-foreground-muted">{failed ? "This picture couldn't load." : "This picture needs Perry to show."}</Text> : null}
      </View>
    );
  }
  return (
    <ScrollView maximumZoomScale={4} minimumZoomScale={1} bouncesZoom centerContent showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}
      style={{ width: side, height: side, borderRadius: MOBILE_SHAPE.group.ios }} className="border-continuous bg-grouped-card">
      <Image testID="library-picture" accessibilityLabel={item.name} accessibilityIgnoresInvertColors resizeMode="contain" onError={() => { if (refetched.current) setFailed(true); else { refetched.current = true; setShown(null); } }}
        source={source} style={{ width: side, height: side }} />
    </ScrollView>
  );
}
