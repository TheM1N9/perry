"use client";

import Link from "next/link";
import { WarmLink } from "../warm-link";
import { useParams, useRouter } from "next/navigation";
import {
  DownloadIcon, FileIcon, FileTextIcon, FolderIcon, InfoIcon, LayoutGridIcon, ListIcon, MusicIcon, PlayIcon, SearchIcon, SparklesIcon, Trash2Icon, XIcon,
} from "lucide-react";
import { memo, useDeferredValue, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAction, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { LibraryDetail, LibraryItem } from "@/convex/library";
import { BY, FROM, HOW, KINDS, LIBRARY_MORE, LIBRARY_MOST, LIBRARY_PAGE, libraryFileUrl, libraryHref, previewOf, type LibraryKind } from "@/convex/lib/library";
import { bytes, errorText, fullDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { FilePreview } from "@/components/ui/file-preview";
import { MediaViewer, ViewerAction, type ViewerItem } from "@/components/ui/media-viewer";
import { AudioPlayer } from "@/components/ui/media-player";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useChatEvent, useStableRecords } from "../chat/render-isolation";
import { EmptyState, List, ListSkeleton, Page, RelativeTime, TopBar, useSearchParam } from "../common";

/**
 * The Library (issue #216): every file the owner gave Perry and every file
 * Perry made, as a gallery or a list, filtered by kind, who, where from and
 * when, and found by name. Each opens on a page of its own: a preview, where
 * it came from, a download, and delete.
 */

type Option = { value: string; label: string };
const ALL = "all";
const KIND_OPTIONS: Option[] = [{ value: ALL, label: "All kinds" }, ...Object.entries(KINDS).map(([value, label]) => ({ value, label }))];
const BY_OPTIONS: Option[] = [{ value: ALL, label: "Anyone" }, { value: "owner", label: "From you" }, { value: "perry", label: "From Perry" }];
const SINCE_OPTIONS: Option[] = [
  { value: ALL, label: "Any time" }, { value: "today", label: "Today" }, { value: "week", label: "Past week" },
  { value: "month", label: "Past month" }, { value: "year", label: "Past year" },
];
const FROM_OPTIONS: Option[] = [
  { value: ALL, label: "Anywhere" }, { value: "web", label: FROM.web }, { value: "telegram", label: FROM.telegram }, { value: "whatsapp", label: FROM.whatsapp },
  { value: "pet", label: FROM.pet }, { value: "job", label: "Schedules" }, { value: "task", label: "Tasks" }, { value: "project", label: "Projects" },
  { value: "folder", label: FROM.folder },
];

function Filter({ label, value, options, onChange }: { label: string; value: string; options: Option[]; onChange: (value: string) => void }) {
  const known = options.some((option) => option.value === value) ? value : ALL;
  return (
    <Select items={options} value={known} onValueChange={(next) => onChange(typeof next === "string" ? next : ALL)}>
      <SelectTrigger aria-label={label} data-filter={label}
        className={cn("h-8 border-transparent bg-transparent px-2 text-muted-foreground hover:bg-muted hover:text-foreground dark:bg-transparent", known !== ALL && "bg-muted text-foreground dark:bg-muted")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} align="start">
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

const KIND_ICON: Record<LibraryKind, typeof FileIcon> = { image: FileIcon, document: FileTextIcon, media: MusicIcon, other: FileIcon };
const extension = (name: string) => (name.includes(".") ? name.split(".").pop()!.toUpperCase().slice(0, 5) : "");
/** Where it came from, without saying it twice: "Telegram", not "Telegram · Telegram". */
const fromLabel = (item: LibraryItem) => {
  const label = item.source.label;
  return item.from === "folder" || label === "Chat" || label.toLowerCase().includes(FROM[item.from].toLowerCase()) ? FROM[item.from] : `${FROM[item.from]} · ${label}`;
};

const NO_ITEMS: LibraryItem[] = [];
const itemKey = (item: LibraryItem) => item.id;

export function Library() {
  const { dashboardKey } = useSession();
  const [view, setView] = useSearchParam("view", "gallery");
  const [kind, setKind] = useSearchParam("kind", ALL);
  const [by, setBy] = useSearchParam("by", ALL);
  const [from, setFrom] = useSearchParam("from", ALL);
  const [since, setSince] = useSearchParam("since", ALL);
  const [q, setQ] = useSearchParam("q", "");
  const [typed, setTyped] = useState(q);
  const needle = useDeferredValue(typed.trim());
  const refresh = useAction(api.library.refresh, { refresh: false });
  // Opened: what Perry wrote in his folder since, and what is gone, is caught up with.
  useEffect(() => { void refresh({ key: dashboardKey }).catch(() => {}); }, [dashboardKey, refresh]);
  // The search goes in the address once typing settles, so a reload or a link keeps it.
  useEffect(() => {
    const timer = window.setTimeout(() => { if (typed.trim() !== q) setQ(typed.trim()); }, 400);
    return () => window.clearTimeout(timer);
    // setQ changes with the address; only the words matter here.
  }, [typed]);
  const pick = (value: string) => (value === ALL ? undefined : value);
  // A screen or two of files, and more as the end comes near: one live list that grows, so a file arriving while older
  // ones show never leaves a gap. The list as it was stands in while a longer one loads; other filters start over.
  const filters = { kind: pick(kind), by: pick(by), from: pick(from), since: pick(since), ...(needle ? { query: needle } : {}) };
  const scope = JSON.stringify(filters);
  const [size, setSize] = useState({ scope, limit: LIBRARY_PAGE });
  const limit = size.scope === scope ? size.limit : LIBRARY_PAGE;
  const page = useQuery(api.library.list, { key: dashboardKey, ...filters, limit });
  const shown = useRef<{ scope: string; page: NonNullable<typeof page> } | undefined>(undefined);
  if (page) shown.current = { scope, page };
  const data = page ?? (shown.current?.scope === scope ? shown.current.page : undefined);
  const items = useStableRecords(data?.items ?? NO_ITEMS, itemKey);
  const older = Boolean(data?.more) && items.length < LIBRARY_MOST;
  const showOlder = useChatEvent(() => { if (page && older) setSize({ scope, limit: Math.min(items.length + LIBRARY_MORE, LIBRARY_MOST) }); });
  const fromOptions = [...FROM_OPTIONS, ...(data?.projects ?? []).map((project) => ({ value: project.id, label: project.name }))];
  const filtered = kind !== ALL || by !== ALL || from !== ALL || since !== ALL || Boolean(needle);
  const router = useRouter();
  const [opened, setOpened] = useState<string | null>(null);
  const viewing = opened === null ? [] : items.map(viewerItem);
  const at = viewing.findIndex((item) => item.key === opened);
  // Paging through the viewer reaches the older files too.
  useEffect(() => { if (at >= 0 && at >= items.length - 3) showOlder(); }, [at, items.length, showOlder]);
  const clear = () => { setTyped(""); router.replace(view === "list" ? "/library?view=list" : "/library", { scroll: false }); };

  if (data && data.total === 0) {
    return (
      <Page title="Library" wide>
        <EmptyState mascot title="No files yet">Files you send Perry, and files he makes, land here.</EmptyState>
      </Page>
    );
  }
  return (
    <Page title="Library" wide description="Your files: uploads, working documents and things Perry made.">
      <div className="space-y-3">
        <InputGroup>
          <InputGroupAddon><SearchIcon /></InputGroupAddon>
          <InputGroupInput type="search" aria-label="Search the Library" placeholder="Search by name" value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
          {typed && <InputGroupAddon align="inline-end"><InputGroupButton size="icon-xs" aria-label="Clear search" onClick={() => setTyped("")}><XIcon /></InputGroupButton></InputGroupAddon>}
        </InputGroup>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filters">
          <Filter label="Kind" value={kind} options={KIND_OPTIONS} onChange={setKind} />
          <Filter label="Who" value={by} options={BY_OPTIONS} onChange={setBy} />
          <Filter label="From" value={from} options={fromOptions} onChange={setFrom} />
          <Filter label="When" value={since} options={SINCE_OPTIONS} onChange={setSince} />
          {filtered && <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={clear}>Clear</Button>}
          <span className="flex-1" />
          <ToggleGroup aria-label="View" value={[view === "list" ? "list" : "gallery"]} onValueChange={(next) => { if (next[0]) setView(next[0]); }} spacing={0}>
            <ToggleGroupItem value="gallery" aria-label="Gallery" size="sm"><LayoutGridIcon /></ToggleGroupItem>
            <ToggleGroupItem value="list" aria-label="List" size="sm"><ListIcon /></ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>
      <div className="mt-6" aria-live="polite">
        {data === undefined ? (view === "list" ? <ListSkeleton rows={5} /> : <GallerySkeleton />)
          : items.length === 0 ? <EmptyState title="Nothing matches" action={<Button variant="outline" size="sm" onClick={clear}>Clear filters</Button>} />
          : view === "list" ? <Rows items={items} onOpen={setOpened} /> : <Gallery items={items} onOpen={setOpened} />}
      </div>
      {older ? <OlderFiles key={scope} count={items.length} onShow={showOlder} />
        : data?.more && <p className="mt-6 text-center text-sm text-muted-foreground">These are the newest {LIBRARY_MOST.toLocaleString()} files. Search or filter to find older ones.</p>}
      <MediaViewer items={viewing} index={at < 0 ? null : at} onIndex={(index) => setOpened(viewing[index]?.key ?? null)} onClose={() => setOpened(null)} />
    </Page>
  );
}

/** How far below the screen the end of the list is when more is asked for, so scrolling on doesn't meet it. */
const OLDER_MARGIN_PX = 1200;

/** The end of the files loaded so far: as it comes near, older ones are asked for (or by its button). Watched afresh each time the list grew. */
function OlderFiles({ count, onShow }: { count: number; onShow: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!end.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) onShow(); }, { rootMargin: `0px 0px ${OLDER_MARGIN_PX}px 0px` });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [count, onShow]);
  return <div ref={end} className="mt-6 flex justify-center"><Button variant="outline" size="sm" onClick={onShow}>Show older files</Button></div>;
}

/** A Library file in the media viewer, with a way to its own page: where it came from, and delete. */
function viewerItem(item: LibraryItem): ViewerItem {
  return {
    key: item.id, name: item.name, url: item.url, download: libraryFileUrl(item.id, true), preview: previewOf(item.contentType, item.name),
    size: item.size, contentType: item.contentType,
    actions: <ViewerAction label="Details" render={<Button size="icon-sm" variant="ghost" render={<WarmLink href={libraryHref(item.id)} />} nativeButton={false} />}><InfoIcon /></ViewerAction>,
  };
}

function GallerySkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" role="status" aria-label="Loading">
      {Array.from({ length: 8 }, (_, index) => <Skeleton key={index} className="aspect-square rounded-xl" />)}
    </div>
  );
}

/** What a tile or row shows of a file: the picture itself, a video's first frame, or its kind. */
function Thumb({ item, className }: { item: LibraryItem; className?: string }) {
  if (item.kind === "image" && item.contentType !== "image/svg+xml") {
    // eslint-disable-next-line @next/next/no-img-element -- a file on this computer, served by /api/media
    return <img src={item.url} alt="" loading="lazy" decoding="async" className={cn("size-full object-cover", className)} />;
  }
  if (item.contentType.startsWith("video/")) {
    return (
      <span className={cn("relative block size-full bg-black", className)}>
        <video src={`${item.url}#t=0.1`} preload="metadata" muted playsInline aria-hidden tabIndex={-1} className="size-full object-cover" />
        <PlayIcon className="absolute top-1/2 left-1/2 size-6 -translate-x-1/2 -translate-y-1/2 fill-white text-white drop-shadow" aria-hidden />
      </span>
    );
  }
  const Icon = KIND_ICON[item.kind];
  return (
    <span className={cn("flex size-full flex-col items-center justify-center gap-1 text-muted-foreground", className)}>
      <Icon className="size-6" aria-hidden />
      {extension(item.name) && <span className="text-2xs font-medium tracking-wide">{extension(item.name)}</span>}
    </span>
  );
}

function Gallery({ items, onOpen }: { items: LibraryItem[]; onOpen: (id: string) => void }) {
  return (
    <ul aria-label="Library" className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 lg:grid-cols-4" data-view="gallery">
      {items.map((item) => <Tile key={item.id} item={item} onOpen={onOpen} />)}
    </ul>
  );
}

/** One file, drawn again only when it changed: the list growing leaves the tiles before it alone. */
const Tile = memo(function Tile({ item, onOpen }: { item: LibraryItem; onOpen: (id: string) => void }) {
  return (
    <li className="group/tile min-w-0" data-kind={item.kind} data-by={item.by} data-from={item.from}>
      {item.contentType.startsWith("audio/") ? (
        // A voice note or song plays where it is; its name opens it.
        <div className="relative flex aspect-square flex-col overflow-hidden rounded-xl bg-muted/60">
          <Thumb item={item} className="flex-1" />
          <AudioPlayer src={item.url} name={item.name} compact className="mx-1.5 mb-1.5 w-[calc(100%-0.75rem)] max-w-none border-transparent" />
        </div>
      ) : (
        <button type="button" onClick={() => onOpen(item.id)} aria-label={`Preview ${item.name}`}
          className="block aspect-square w-full cursor-zoom-in overflow-hidden rounded-xl bg-muted/60 outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Thumb item={item} className="transition-transform duration-300 group-hover/tile:scale-[1.02]" />
        </button>
      )}
      <WarmLink href={libraryHref(item.id)} className="mt-1.5 block truncate text-sm font-medium underline-offset-2 hover:underline" title={item.name}>
        {item.name}
      </WarmLink>
      <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
        {item.by === "perry" && <SparklesIcon className="size-3 shrink-0" aria-label="Made by Perry" />}
        <RelativeTime at={item.createdAt} />
      </p>
    </li>
  );
});

function Rows({ items, onOpen }: { items: LibraryItem[]; onOpen: (id: string) => void }) {
  return (
    <List label="Library">
      {items.map((item) => <Row key={item.id} item={item} onOpen={onOpen} />)}
    </List>
  );
}

const Row = memo(function Row({ item, onOpen }: { item: LibraryItem; onOpen: (id: string) => void }) {
  return (
    <li className="relative flex items-center gap-3 py-2.5" data-kind={item.kind} data-by={item.by} data-from={item.from}>
      <button type="button" onClick={() => onOpen(item.id)} aria-label={`Preview ${item.name}`}
        className="relative z-10 size-10 shrink-0 cursor-zoom-in overflow-hidden rounded-lg bg-muted/60 outline-none focus-visible:ring-2 focus-visible:ring-ring"><Thumb item={item} /></button>
      <div className="min-w-0 flex-1">
        <WarmLink href={libraryHref(item.id)} className="block truncate text-md after:absolute after:inset-0 hover:underline underline-offset-2">{item.name}</WarmLink>
        <p className="truncate text-xs text-muted-foreground">
          {bytes(item.size)} · {BY[item.by]} · {fromLabel(item)}{item.project ? ` · ${item.project.name}` : ""}
        </p>
      </div>
      <RelativeTime at={item.createdAt} className="shrink-0 text-xs text-muted-foreground" />
    </li>
  );
});

// --- One item ------------------------------------------------------------------------------------

export function LibraryItemScreen() {
  const { dashboardKey } = useSession();
  const params = useParams<{ id: string }>()!;
  const id = params.id;
  const item = useQuery(api.library.get, { key: dashboardKey, id });
  useEffect(() => { if (item) document.title = `${item.name} · Perry`; }, [item?.name]);
  if (item === undefined) return <Page title="Library"><ListSkeleton rows={4} /></Page>;
  if (item === null) {
    return (
      <Page title="Library">
        <EmptyState mascot title="This file isn't here" action={<Button variant="outline" size="sm" render={<WarmLink href="/library" />}>Library</Button>}>
          It may have been deleted.
        </EmptyState>
      </Page>
    );
  }
  return <ItemView item={item} />;
}

function ItemView({ item }: { item: LibraryDetail }) {
  const { dashboardKey } = useSession();
  const router = useRouter();
  const remove = useAction(api.library.remove);
  const [asking, setAsking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const download = libraryFileUrl(item.id, true);
  const folder = item.path ? item.path.replace(/[\\/][^\\/]*$/, "") : "";
  const doRemove = async () => {
    setAsking(false);
    setRemoving(true);
    try {
      const done = await remove({ key: dashboardKey, id: item.id });
      toast.success(done.kept ? "Removed from the Library. The file is still on this computer." : "Deleted.");
      router.replace("/library");
    } catch (cause) {
      toast.error(`Couldn't delete it: ${errorText(cause)}`);
      setRemoving(false);
    }
  };
  return (
    <>
      <TopBar actions={<>
        <ViewerAction label="Download" render={<Button variant="ghost" size="icon-sm" nativeButton={false} render={<a href={download} download={item.name} />} />}><DownloadIcon /></ViewerAction>
        <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={removing} aria-busy={removing || undefined} onClick={() => setAsking(true)}>
          {removing ? <Spinner /> : <Trash2Icon />}Delete
        </Button>
      </>}>
        <WarmLink href="/library" className="text-muted-foreground hover:text-foreground">Library</WarmLink>
        <span className="text-muted-foreground/60" aria-hidden>/</span>
        <span className="truncate">{item.name}</span>
      </TopBar>
      <main id="content" tabIndex={-1} className="flex-1 outline-none">
        <div className="mx-auto w-full max-w-4xl px-4 pb-24 pt-4 sm:px-8 sm:pt-8">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] break-words">{item.name}</h1>
          <div className="mt-6" data-preview={item.preview ?? "none"}>
            <FilePreview item={{ ...item, download }} />
          </div>
          <dl className="mt-8 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm" aria-label="Details">
            <dt className="text-muted-foreground">Size</dt>
            <dd>{bytes(item.size)} · {KINDS[item.kind].replace(/s$/, "").replace("Audio and video", "Audio or video")}</dd>
            <dt className="text-muted-foreground">Added</dt>
            <dd>{fullDate(item.createdAt)}</dd>
            <dt className="text-muted-foreground">By</dt>
            <dd>{BY[item.by]} · {HOW[item.how]}</dd>
            <dt className="text-muted-foreground">From</dt>
            <dd data-source>
              {FROM[item.from]}
              {fromLabel(item) !== FROM[item.from] && <> · {item.source.href ? <Link href={item.source.href} className="underline underline-offset-2 hover:text-foreground">{item.source.label}</Link> : <span className="text-muted-foreground">{item.source.label}</span>}</>}
            </dd>
            {item.project && <><dt className="text-muted-foreground">Project</dt><dd>{item.project.name}</dd></>}
            {item.path && (
              <>
                <dt className="text-muted-foreground">Saved in</dt>
                <dd className="flex min-w-0 items-center gap-1.5 font-mono text-xs [overflow-wrap:anywhere]"><FolderIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />{folder}</dd>
              </>
            )}
          </dl>
        </div>
      </main>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {item.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {item.deletes ? "It's deleted from this computer, and its chat says it was removed." : "It leaves the Library and its chat says it was removed. The file stays where it is."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void doRemove()}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
