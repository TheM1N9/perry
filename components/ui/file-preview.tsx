"use client";

import { FileIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { pinchZoomImage } from "@/lib/pinch";
import type { previewOf } from "@/convex/lib/library";
import { LazyMarkdown, loadMarkdown, MarkdownLoading } from "@/components/dashboard/chat/lazy-markdown";
import { AudioPlayer, VideoPlayer } from "./media-player";

const TEXT_LIMIT = 200_000;

/** An image a pinch (or Ctrl and the wheel) enlarges in place; a double click returns it. */
function ZoomableImage({ src, name }: { src: string; name: string }) {
  const box = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => (box.current && image.current ? pinchZoomImage(box.current, image.current) : undefined), []);
  return (
    <div ref={box} className="mx-auto max-h-[70vh] w-fit max-w-full overflow-auto rounded-xl">
      {/* eslint-disable-next-line @next/next/no-img-element -- a file on this computer, served by /api/media */}
      <img ref={image} src={src} alt={name} className="block max-h-[70vh] max-w-full object-contain" />
    </div>
  );
}

export function FilePreview({ item }: { item: { name: string; url: string; preview: ReturnType<typeof previewOf>; download?: string } }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setText(null); setFailed(false);
    if (item.preview !== "text" && item.preview !== "markdown") return;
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
      if (!controller.signal.aborted) setText(content + (length >= TEXT_LIMIT ? "\n[Preview shortened; download to read the full file.]" : ""));
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [item.preview, item.url]);
  const none = (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl bg-muted/50 py-16 text-muted-foreground">
      <FileIcon className="size-8" aria-hidden />
      <p className="text-sm">No preview for this kind of file.</p>
    </div>
  );
  switch (item.preview) {
    case "image":
      return <ZoomableImage key={item.url} src={item.url} name={item.name} />;
    case "video": return <VideoPlayer src={item.url} name={item.name} download={item.download ?? item.url} className="max-h-[70vh]" />;
    case "audio": return <AudioPlayer src={item.url} name={item.name} download={item.download ?? item.url} className="max-w-lg" />;
    case "pdf": return <iframe src={item.url} title={item.name} className="h-[70vh] w-full rounded-xl border" />;
    case "markdown":
    case "text":
      if (failed) return none;
      if (text === null) return <MarkdownLoading />;
      return item.preview === "markdown"
        ? <article className="max-h-[70vh] overflow-auto rounded-xl bg-muted/40 px-5 py-4" data-text-preview><LazyMarkdown text={text} /></article>
        : <pre className="max-h-[70vh] overflow-auto rounded-xl bg-muted/40 px-5 py-4 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]" data-text-preview>{text}</pre>;
    default: return none;
  }
}
