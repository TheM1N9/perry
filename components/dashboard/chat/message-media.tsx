"use client";

import { DownloadIcon, PlayIcon } from "lucide-react";
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { previewOf } from "@/convex/lib/library";
import { cn } from "@/lib/utils";
import { FileTypeIcon } from "@/components/ui/file-type-icon";
import { clock } from "@/components/ui/media-player";
import { MediaViewer, type ViewerItem } from "@/components/ui/media-viewer";

/**
 * The pictures, clips, sound and files a message shows, wherever they are in it: attachments, pictures and file links in
 * its words, the pages its steps looked at. Each part registers what it shows (as data, never a decoded picture) with the
 * message's MediaGroup, and the viewer walks them all in the order they read on the page.
 */
export type ChatMedia = ViewerItem & { contentType: string };

export const isPicture = (media: { contentType: string }) => media.contentType.startsWith("image/") && media.contentType !== "image/svg+xml";
export const isVideo = (media: { contentType: string }) => media.contentType.startsWith("video/");
export const isAudio = (media: { contentType: string }) => media.contentType.startsWith("audio/");

/** One file of a chat's (/api/media/<id>, with or without a query) is one item, however many times the message shows it. */
export const mediaKey = (url: string) => url.startsWith("/api/media/") ? url.split(/[?#]/)[0]! : url;
/** Where a file of the chat's downloads from. */
export const downloadUrl = (url: string) => url.startsWith("/api/media/") ? `${url}${url.includes("?") ? "&" : "?"}download=1` : url;
/**
 * Where it shows inline. Pictures, clips and sound play inline at the plain address, so every part of the page shares
 * one fetch; a PDF or text shows inline only when asked (`preview`), and anything else downloads (app/api/media/store.ts).
 */
export function chatMedia(file: { url: string; name: string; contentType: string; caption?: ReactNode }): ChatMedia {
  const preview = previewOf(file.contentType, file.name);
  const base = mediaKey(file.url);
  const inline = preview === "image" || preview === "video" || preview === "audio" || !base.startsWith("/api/media/") ? base : `${base}?preview`;
  return { key: base, name: file.name, url: base.startsWith("/api/media/") ? inline : file.url, download: downloadUrl(base), preview, contentType: file.contentType, caption: file.caption };
}

type Part = { element: Element; items: ViewerItem[] };
type Group = { register: (id: string, part: Part) => () => void; open: (key: string) => void };
const MediaContext = createContext<Group | null>(null);

/** The parts in the order they are on the page, each file once. */
function inReadingOrder(parts: Iterable<Part>): ViewerItem[] {
  const sorted = [...parts].filter((part) => part.element.isConnected)
    .sort((a, b) => a.element === b.element ? 0 : a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  const seen = new Set<string>();
  return sorted.flatMap((part) => part.items.filter((item) => !seen.has(item.key) && seen.add(item.key)));
}

/**
 * The media of one message and its one viewer (lazy, media-viewer.tsx). Parts register as they mount and leave as they
 * unmount, so the map holds only what is on the page; nothing renders again for them until the viewer is open.
 */
export function MediaGroup({ children }: { children: ReactNode }) {
  const [parts] = useState(() => new Map<string, Part>());
  const [opened, setOpened] = useState<string | null>(null);
  const [, setChanged] = useState(0);
  const open = useRef(false);
  useEffect(() => { open.current = opened !== null; }, [opened]);
  const group = useMemo<Group>(() => ({
    register(id, part) {
      parts.set(id, part);
      if (open.current) setChanged((n) => n + 1);
      return () => {
        if (parts.get(id) !== part) return;
        parts.delete(id);
        if (open.current) setChanged((n) => n + 1);
      };
    },
    open: setOpened,
  }), [parts]);
  const items = opened === null ? [] : inReadingOrder(parts.values());
  const at = items.findIndex((item) => item.key === opened);
  return (
    <MediaContext.Provider value={group}>
      {children}
      <MediaViewer items={items} index={at < 0 ? null : at} onIndex={(index) => setOpened(items[index]?.key ?? null)} onClose={() => setOpened(null)} />
    </MediaContext.Provider>
  );
}

/** A part outside any message (a composer, a note) gets a group of its own. */
export function InMediaGroup({ children }: { children: ReactNode }) {
  return useContext(MediaContext) ? children : <MediaGroup>{children}</MediaGroup>;
}

/**
 * Registers `items` (memoized by the caller) with the message's group, placed where `ref` is on the page; returns
 * what opens one. Only inside an InMediaGroup or MediaGroup.
 */
export function useMedia<T extends Element>(items: ViewerItem[]): { ref: RefObject<T | null>; open: (key: string) => void } {
  const group = useContext(MediaContext);
  if (!group) throw new Error("useMedia needs a MediaGroup");
  const id = useId();
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    if (!ref.current || !items.length) return;
    return group.register(id, { element: ref.current, items });
  }, [group, id, items]);
  return { ref, open: group.open };
}

/**
 * Stops drawing an element once it has been on screen and scrolled away, at the size it last had: its pictures are
 * then not painted, so the browser can drop their decoded copies, and draws it again before it scrolls back in. One
 * observer for the page; each element is let go the first time it leaves (it is never observed twice).
 */
let awayObserver: IntersectionObserver | undefined;
/**
 * skipWhileAway for a row mounted out of view, above the row being read ("Load earlier messages"): skipped from the
 * start, so mounting it costs no style, layout or paint until it comes near the view. It is out of view, so there is no
 * blank frame to see; Chrome draws it before it scrolls in, and keeps the place of what is read as its height settles.
 */
export function skipFromStart(element: HTMLElement | null) {
  if (element) element.style.contentVisibility = "auto";
}

export function skipWhileAway(element: HTMLElement | null) {
  if (!element || typeof IntersectionObserver === "undefined") return;
  awayObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) continue;
      (entry.target as HTMLElement).style.contentVisibility = "auto";
      awayObserver!.unobserve(entry.target);
    }
  });
  awayObserver.observe(element);
  return () => awayObserver?.unobserve(element);
}

/** A download that shows on hover or focus where there is a pointer; on a touch screen it lives in the viewer. */
export function HoverDownload({ item, className }: { item: ViewerItem; className?: string }) {
  return (
    <a href={item.download ?? item.url} download={item.name} aria-label={`Download ${item.name}`} title="Download"
      className={cn("absolute grid size-7 place-items-center rounded-full opacity-0 outline-none transition-opacity duration-fast group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:hidden [&_svg]:size-3.5",
        className ?? "top-1.5 right-1.5 bg-black/55 text-white backdrop-blur-sm")}>
      <DownloadIcon aria-hidden />
    </a>
  );
}

/** A video's first frame, a play glyph and its length. */
function VideoThumb({ url }: { url: string }) {
  const [length, setLength] = useState("");
  return <>
    {/* #t=0.1 makes the first frame the poster, where a browser would show black. */}
    <video src={`${url}#t=0.1`} preload="metadata" muted playsInline aria-hidden tabIndex={-1} className="size-full bg-black object-cover"
      onLoadedMetadata={(event) => { const seconds = event.currentTarget.duration; if (Number.isFinite(seconds)) setLength(clock(seconds)); }} />
    <span className="absolute top-1/2 left-1/2 grid size-10 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white backdrop-blur-sm" aria-hidden>
      <PlayIcon className="size-4 translate-x-px fill-current" />
    </span>
    {length && <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1 text-2xs text-white nums" aria-hidden>{length}</span>}
  </>;
}

// rounded-none and max-h-none: in a reply, the chat's prose rounds and caps every picture (globals.css, .prose-chat img).
const tileButton = "block size-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
// Out of view, a tile keeps the size it was drawn at (skipWhileAway).
const remembered = "[contain-intrinsic-size:auto_24rem_auto_16rem]";

/** Pictures and videos together, as two side by side or a 2×2 grid; past four, the last says how many more. */
function Collage({ items, onOpen }: { items: ChatMedia[]; onOpen: (key: string) => void }) {
  const shown = items.slice(0, 4);
  const more = items.length - shown.length;
  return (
    <div ref={skipWhileAway} data-collage={items.length} className={cn("grid w-full max-w-sm gap-0.5 overflow-hidden rounded-xl", remembered,
      items.length === 2 ? "aspect-[2/1] grid-cols-2" : "aspect-square grid-cols-2 grid-rows-2")}>
      {shown.map((item, index) => {
        const last = more > 0 && index === shown.length - 1;
        return (
          <div key={item.key} className={cn("group/tile relative min-h-0 min-w-0 bg-muted", items.length === 3 && index === 0 && "row-span-2")}>
            <button type="button" onClick={() => onOpen(item.key)} aria-label={`Preview ${item.name}`} className={tileButton}>
              {/* eslint-disable-next-line @next/next/no-img-element -- a file on this computer, served by /api/media */}
              {isPicture(item) ? <img src={item.url} alt="" loading="lazy" decoding="async" className="size-full max-h-none rounded-none object-cover" /> : <VideoThumb url={item.url} />}
              {last && <span className="absolute inset-0 grid place-items-center bg-black/55 text-2xl font-medium text-white nums">+{more}</span>}
            </button>
            {!last && <HoverDownload item={item} />}
          </div>
        );
      })}
    </div>
  );
}

/** One picture, as large as a message allows, at its own shape; one clip, as its first frame. */
function Single({ item, onOpen }: { item: ChatMedia; onOpen: (key: string) => void }) {
  const picture = isPicture(item);
  return (
    <div ref={skipWhileAway} className={cn("group/tile relative max-w-full overflow-hidden rounded-xl bg-muted", remembered, !picture && "aspect-video w-full sm:max-w-sm")}>
      <button type="button" onClick={() => onOpen(item.key)} aria-label={`Preview ${item.name}`} className={tileButton}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a file on this computer, served by /api/media */}
        {picture ? <img src={item.url} alt={item.name} loading="lazy" decoding="async" className="block max-h-80 max-w-full rounded-none object-cover sm:max-w-sm" />
          : <VideoThumb url={item.url} />}
      </button>
      <HoverDownload item={item} />
    </div>
  );
}

/** Pictures and clips that come together: one alone, or several as one collage. */
export function Tiles({ items, onOpen }: { items: ChatMedia[]; onOpen: (key: string) => void }) {
  if (!items.length) return null;
  return items.length === 1 ? <Single item={items[0]!} onOpen={onOpen} /> : <Collage items={items} onOpen={onOpen} />;
}

/** A file to open: its kind and name. */
export function Chip({ item, onOpen }: { item: ChatMedia; onOpen: (key: string) => void }) {
  return (
    <div className="group/tile relative max-w-64 min-w-0">
      {/* A link, so it can be copied or opened in a new tab; a plain click opens the viewer. */}
      <a href={item.url} aria-label={`Preview ${item.name}`} title={item.name}
        onClick={(event) => { if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onOpen(item.key); }}
        className="flex h-10 w-full cursor-pointer items-center gap-2 rounded-lg bg-muted pr-3 pl-2.5 text-sm font-normal text-foreground no-underline transition-colors duration-fast outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring">
        <FileTypeIcon name={item.name} contentType={item.contentType} className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{item.name}</span>
      </a>
      <HoverDownload item={item} className="top-1.5 right-1.5 rounded-md bg-muted text-muted-foreground hover:text-foreground" />
    </div>
  );
}
