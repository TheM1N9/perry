"use client";

import {
  DownloadIcon, FileArchiveIcon, FileAudioIcon, FileCodeIcon, FileIcon, FileImageIcon, FileSpreadsheetIcon, FileTextIcon, FileVideoIcon,
  FileXIcon, RotateCwIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { pinchZoomImage } from "@/lib/pinch";
import type { previewOf } from "@/convex/lib/library";
import { bytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { LazyMarkdown, loadMarkdown, MarkdownLoading } from "@/components/dashboard/chat/lazy-markdown";
import { Button } from "./button";
import { AudioPlayer, VideoPlayer } from "./media-player";

const TEXT_LIMIT = 200_000;

/** A file the preview can show: where it plays from, where it downloads from, and what kind of preview it gets. */
export type Previewable = {
  name: string;
  /** Served inline. */
  url: string;
  /** Served as an attachment; the inline address when unset. */
  download?: string;
  preview: ReturnType<typeof previewOf>;
  size?: number;
  contentType?: string;
  /** Registered, but its file is gone or unreadable. */
  unavailable?: boolean;
};

const ARCHIVE = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/i;
const SHEET = /\.(csv|tsv|xlsx?|numbers|ods)$/i;
const CODE = /\.(m?[jt]sx?|py|rb|go|rs|java|c|cpp|h|swift|kt|sh|json|ya?ml|toml|html?|css|sql)$/i;

/** The icon for a kind of file, from its type and name. */
export function FileTypeIcon({ name, contentType = "", className }: { name: string; contentType?: string; className?: string }) {
  const Icon = contentType.startsWith("image/") ? FileImageIcon
    : contentType.startsWith("video/") ? FileVideoIcon
    : contentType.startsWith("audio/") ? FileAudioIcon
    : ARCHIVE.test(name) || /zip|compressed|x-tar/.test(contentType) ? FileArchiveIcon
    : SHEET.test(name) ? FileSpreadsheetIcon
    : CODE.test(name) ? FileCodeIcon
    : contentType.startsWith("text/") || contentType === "application/pdf" || /\.(md|txt|pdf|docx?|rtf|pages|odt)$/i.test(name) ? FileTextIcon
    : FileIcon;
  return <Icon className={className} aria-hidden />;
}

/** An image a pinch (or Ctrl and the wheel) enlarges in place; a double click returns it. */
function ZoomableImage({ src, name, tall }: { src: string; name: string; tall: string }) {
  const box = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => (box.current && image.current ? pinchZoomImage(box.current, image.current) : undefined), []);
  return (
    <div ref={box} data-zoomable className={cn("mx-auto w-fit max-w-full overflow-auto rounded-lg", tall)}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a file on this computer, served by /api/media */}
      <img ref={image} src={src} alt={name} draggable={false} className={cn("block max-w-full object-contain", tall)} />
    </div>
  );
}

/** A file with nothing to show: what it is, and the one thing to do with it. */
function Document({ item }: { item: Previewable }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center" data-preview-none>
      <FileTypeIcon name={item.name} contentType={item.contentType} className="size-16 stroke-[1.25] text-muted-foreground" />
      <div className="max-w-xs">
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{item.name}</p>
        {item.size !== undefined && <p className="mt-0.5 text-xs text-muted-foreground nums">{bytes(item.size)}</p>}
      </div>
      <Button className="mt-1" nativeButton={false} render={<a href={item.download ?? item.url} download={item.name} />}>
        <DownloadIcon data-icon="inline-start" />Download
      </Button>
    </div>
  );
}

/**
 * One file, shown as well as it can be: a zoomable picture, a player, a PDF, or its text. `fill` sizes it to the
 * screen, for the media viewer; otherwise it sits in a page. A file that fails to load offers a retry, and one with
 * no preview offers its download.
 */
export function FilePreview({ item, fill = false, autoPlay = false, onRetry }: {
  item: Previewable; fill?: boolean; autoPlay?: boolean; onRetry?: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const tall = fill ? "max-h-[calc(100dvh-7.5rem)]" : "max-h-[70vh]";
  // A picture or player that fails to load says so with an `error` event, which doesn't bubble but is caught on the way down.
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    // Not a picture inside a Markdown file's text: that one is the file's own to show broken.
    const onError = (event: Event) => {
      if ((event.target instanceof HTMLMediaElement || event.target instanceof HTMLImageElement) && !event.target.closest("[data-text-preview]")) setFailed(true);
    };
    node.addEventListener("error", onError, true);
    return () => node.removeEventListener("error", onError, true);
  }, [item.url, item.unavailable, attempt, failed]);
  useEffect(() => {
    setText(null); setFailed(false);
    if (item.unavailable || (item.preview !== "text" && item.preview !== "markdown")) return;
    // Fetched beside the file, so its text rarely waits for the renderer.
    if (item.preview === "markdown") void loadMarkdown().catch(() => {});
    const controller = new AbortController();
    void fetch(item.url, { headers: { Range: `bytes=0-${TEXT_LIMIT - 1}` }, signal: controller.signal }).then(async response => {
      if (!response.ok || !response.body) throw new Error("File unavailable.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let content = "", length = 0;
      try {
        while (length < TEXT_LIMIT) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = value.subarray(0, TEXT_LIMIT - length);
          length += chunk.length; content += decoder.decode(chunk, { stream: true });
        }
        content += decoder.decode();
      } finally { await reader.cancel(); }
      if (!controller.signal.aborted) setText(content + (length >= TEXT_LIMIT ? "\n…" : ""));
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [item.preview, item.url, item.unavailable, attempt]);

  if (item.unavailable || failed) {
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-muted-foreground" data-preview-failed>
        <FileXIcon className="size-12 stroke-[1.25]" aria-hidden />
        <span className="sr-only">{item.name} didn&apos;t load.</span>
        <Button size="icon-sm" variant="ghost" aria-label="Retry" title="Retry" onClick={() => { onRetry?.(); setFailed(false); setAttempt((was) => was + 1); }}>
          <RotateCwIcon />
        </Button>
      </div>
    );
  }
  const card = cn("w-full overflow-auto rounded-lg", fill ? "h-full max-w-3xl bg-background" : cn("bg-muted/40", tall));
  let body;
  switch (item.preview) {
    case "image": body = <ZoomableImage src={item.url} name={item.name} tall={tall} />; break;
    case "video":
      body = <VideoPlayer src={item.url} name={item.name} autoPlay={autoPlay} download={fill ? undefined : item.download ?? item.url}
        className={cn(tall, fill && "w-full max-w-6xl")} />;
      break;
    case "audio": body = <AudioPlayer src={item.url} name={item.name} download={fill ? undefined : item.download ?? item.url} className="max-w-md" />; break;
    case "pdf": body = <iframe src={item.url} title={item.name} className={cn("w-full rounded-lg border bg-white", fill ? "h-full max-w-4xl" : "h-[70vh]")} />; break;
    case "markdown":
    case "text":
      body = text === null ? <MarkdownLoading />
        : item.preview === "markdown" ? <article className={cn(card, "px-5 py-4")} data-text-preview><LazyMarkdown text={text} /></article>
        : <pre className={cn(card, "px-5 py-4 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]")} data-text-preview>{text}</pre>;
      break;
    default: body = <Document item={item} />;
  }
  return <div ref={box} key={attempt} className="contents">{body}</div>;
}
