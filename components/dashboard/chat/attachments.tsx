"use client";

import { FileIcon, FileXIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { ChatMessage } from "@/convex/dashboard";
import { useMutation } from "@/client/react";
import { useDashboardKey } from "@/lib/session";
import { FileTypeIcon } from "@/components/ui/file-type-icon";
import { bytes, errorText } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { AudioPlayer, VideoPlayer } from "@/components/ui/media-player";
import { chatMedia, Chip, InMediaGroup, isAudio, isPicture, isVideo, Tiles, useMedia, type ChatMedia } from "./message-media";

/** A file in a message; `removed` once it was deleted from the Library, with no address. */
export type Attachment = ChatMessage["attachments"][number];

function KeepScreenshot({ frame }: { frame: NonNullable<Attachment["screenshot"]> }) {
  const key = useDashboardKey();
  const keep = useMutation(api.media.keepScreenshot);
  if (frame.kept) return <span className="text-xs text-muted-foreground">Kept</span>;
  return <Button type="button" size="sm" variant="outline"
    onClick={() => void keep({ key, id: frame.id }).catch(cause => toast.error(errorText(cause)))}>
    Keep this one
  </Button>;
}

/** A file in a message, as the viewer and the tiles show it; a screenshot keeps its Keep button under it there. */
function mediaOf(file: Attachment): ChatMedia {
  return chatMedia({ url: file.url, name: file.fileName, contentType: file.contentType, caption: file.screenshot && <KeepScreenshot frame={file.screenshot} /> });
}

/**
 * What a message carries: pictures and videos as one collage, audio as a player, anything else as a file to open.
 * Each opens in the message's media viewer (message-media.tsx), which walks everything the message shows.
 */
export function AttachmentList(props: { attachments: Attachment[]; align?: "start" | "end"; compact?: boolean }) {
  if (!props.attachments.length) return null;
  return <InMediaGroup><Attachments {...props} /></InMediaGroup>;
}

function Attachments({ attachments, align = "start", compact = false }: { attachments: Attachment[]; align?: "start" | "end"; compact?: boolean }) {
  const { present, visual, shots, audio, documents, items } = useMemo(() => {
    const present = attachments.filter((file) => !file.removed).map((file) => ({ file, media: mediaOf(file) }));
    const visual = present.filter(({ file, media }) => !file.screenshot && (isPicture(media) || isVideo(media)));
    const shots = present.filter(({ file, media }) => file.screenshot && isPicture(media));
    const audio = present.filter((entry) => !visual.includes(entry) && !shots.includes(entry) && isAudio(entry.media));
    const documents = present.filter((entry) => !visual.includes(entry) && !shots.includes(entry) && !audio.includes(entry));
    const items = (compact ? present : [...visual, ...shots, ...audio, ...documents]).map(({ media }) => media);
    return { present, visual, shots, audio, documents, items };
  }, [attachments, compact]);
  const { ref, open } = useMedia<HTMLDivElement>(items);
  if (compact) {
    return (
      <div ref={ref} className={cn("flex flex-wrap gap-2", align === "end" && "justify-end")}>
        {attachments.map((attachment, index) => {
          if (attachment.removed && attachment.screenshot) {
            return <p key={attachment.id ?? index} data-removed className="w-full text-sm text-muted-foreground [overflow-wrap:anywhere]">Screenshot removed, summary: {attachment.screenshot.summary}</p>;
          }
          const media = present.find(({ file }) => file === attachment)?.media;
          return <Button type="button" key={attachment.id ?? index} variant="ghost" onClick={() => media && open(media.key)} disabled={attachment.removed}
            aria-label={`Preview ${attachment.fileName}`} title={attachment.fileName}
            className="size-16 overflow-hidden rounded-lg border bg-muted p-0 hover:bg-muted">
            {/* eslint-disable-next-line @next/next/no-img-element -- a file on this computer, served by /api/media */}
            {media && isPicture(media) ? <img src={media.url} alt={attachment.fileName} className="size-full object-cover" />
              : <span className="flex size-full flex-col justify-end gap-1 p-1.5 text-left text-2xs leading-tight"><FileTypeIcon name={attachment.fileName} contentType={attachment.contentType} className="mb-auto size-4 text-muted-foreground" /><span className="max-w-full truncate">{attachment.fileName}</span></span>}
          </Button>;
        })}
      </div>
    );
  }
  const removed = attachments.filter((file) => file.removed);
  const lone = visual.length === 1 && isVideo(visual[0]!.media) ? visual[0]! : null;
  return (
    <div ref={ref} className={cn("mt-2 flex flex-col gap-2", align === "end" ? "items-end" : "items-start")}>
      {lone ? <div className="w-full max-w-full sm:max-w-md">
          <VideoPlayer src={lone.media.url} name={lone.media.name} download={lone.media.download} className="max-h-72" />
        </div>
        : <Tiles items={visual.map(({ media }) => media)} onOpen={open} />}
      {shots.map(({ file, media }) => <div key={media.key} className={cn("flex max-w-full flex-col gap-1", align === "end" ? "items-end" : "items-start")}>
        <Tiles items={[media]} onOpen={open} />
        <KeepScreenshot frame={file.screenshot!} />
      </div>)}
      {audio.map(({ media }) => <AudioPlayer key={media.key} src={media.url} name={media.name} download={media.download} className="w-full sm:w-80" />)}
      {(documents.length > 0 || removed.length > 0) && <div className={cn("flex max-w-full flex-wrap gap-2", align === "end" && "justify-end")}>
        {documents.map(({ media }) => <Chip key={media.key} item={media} onOpen={open} />)}
        {removed.map((file, index) => file.screenshot
          ? <p key={file.id ?? `removed-${index}`} data-removed className="w-full text-sm text-muted-foreground [overflow-wrap:anywhere]">Screenshot removed, summary: {file.screenshot.summary}</p>
          : <span key={`removed-${index}-${file.fileName}`} data-removed
            className="flex h-10 max-w-64 items-center gap-2 rounded-lg border border-dashed px-3 text-sm text-muted-foreground">
            <FileXIcon className="size-4 shrink-0" aria-hidden />
            <span className="truncate line-through decoration-muted-foreground/50">{file.fileName}</span>
            <span className="sr-only">removed</span>
          </span>)}
      </div>}
    </div>
  );
}

/** Files picked for the next message, with previews and a way to take each back out. */
export function PickedFiles({ files, onRemove, disabled, className }: { files: File[]; onRemove: (file: File) => void; disabled?: boolean; className?: string }) {
  const [previews, setPreviews] = useState<Map<File, string>>(new Map());
  useEffect(() => {
    const next = new Map(files.filter((file) => /^(image|video)\//.test(file.type)).map((file) => [file, URL.createObjectURL(file)]));
    setPreviews(next);
    return () => next.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);
  if (!files.length) return null;
  return (
    <ul aria-label="Attached files" className={cn("flex gap-2 overflow-x-auto px-3 pt-3", className)}>
      {files.map((file, index) => {
        const url = previews.get(file);
        return (
          <li key={`${index}-${file.name}-${file.lastModified}`} title={`${file.name} · ${bytes(file.size)}`}
            className="group/file relative size-16 shrink-0 overflow-hidden rounded-lg border bg-muted">
            {url && file.type.startsWith("image/") ? <img src={url} alt={file.name} className="size-full object-cover" />
              : url ? <video src={url} muted playsInline preload="metadata" aria-label={file.name} className="size-full object-cover" />
              : (
                <span className="flex size-full flex-col justify-end p-1.5 text-2xs leading-tight">
                  <FileIcon className="mb-auto size-4 text-muted-foreground" />
                  <span className="truncate font-medium">{file.name}</span>
                  <span className="text-muted-foreground">{bytes(file.size)}</span>
                </span>
              )}
            <Button type="button" variant="secondary" size="icon-xs" aria-label={`Remove ${file.name}`} disabled={disabled} onClick={() => onRemove(file)}
              className="absolute top-1 right-1 size-5 rounded-full bg-background/90 shadow-sm disabled:hidden">
              <XIcon className="size-3" />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
