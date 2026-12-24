/**
 * A photo, video, sound or document as the phone shows it: in a chat's collage, the Library, and the full-screen
 * viewer (viewer.tsx). The viewer is one for the whole app, opened from anywhere with `openMedia`; what it shows is
 * held in one slot here, replaced by the next opening and emptied on closing, so nothing piles up while the app stays
 * open for days.
 */
import { useSyncExternalStore } from "react";
import { previewOf } from "@/convex/lib/library";
import { encodeVisual, visualTitle } from "@/lib/visual";
import { fetchFile, imageSource, keptFile, type Server } from "~/library/files";

export type MediaKind = "image" | "video" | "audio" | "document";

export type MediaItem = {
  /** Stable across renders: a React key, and the poster cache's. */
  key: string;
  name: string;
  contentType: string;
  kind: MediaKind;
  /** What to show or stream: a file on the phone, or Perry's address with the phone's key. */
  source: { uri: string; headers?: Record<string, string> };
  size?: number;
  /** A screenshot Perry hasn't been told to keep: not written to the picture cache. */
  transient?: boolean;
  /** The file on this phone, downloaded first when it isn't: for Share and the phone's own preview. */
  local: (signal: AbortSignal) => Promise<string>;
  /** The Library's page for it: details and Delete. */
  info?: () => void;
};

/** What a file is to the phone: a picture, a video, a sound, or anything else (a document). */
export function kindOf(contentType: string, name: string): MediaKind {
  const preview = previewOf(contentType.split(";")[0].trim().toLowerCase(), name);
  if (preview === "image" || preview === "video" || preview === "audio") return preview;
  // A file sent without its type: its name says.
  if (/\.(jpe?g|png|gif|webp|heic|heif)$/i.test(name) && contentType === "application/octet-stream") return "image";
  if (/\.(mp4|mov|m4v)$/i.test(name) && contentType === "application/octet-stream") return "video";
  if (/\.(m4a|mp3|aac|wav|ogg|webm)$/i.test(name) && contentType === "application/octet-stream") return "audio";
  return "document";
}

/** A file already on the phone: it is its own copy. */
export function phoneItem(file: { uri: string; name: string; contentType: string; size?: number }): MediaItem {
  return { key: file.uri, name: file.name, contentType: file.contentType, kind: kindOf(file.contentType, file.name), source: { uri: file.uri }, size: file.size, local: async () => file.uri };
}

/** A chat's attachment on Perry (`/api/media/<id>`), downloaded into the Library's capped cache to share or preview. */
export function chatItem(server: Server, file: { url: string; name: string; contentType: string; transient?: boolean }): MediaItem {
  const uri = file.url.startsWith("/") ? `${server.url.replace(/\/+$/, "")}${file.url}` : file.url;
  const id = `chat-${file.url.replace(/^.*\/api\/media\//, "").replace(/[?#].*$/, "")}`;
  const ref = { id, name: file.name, contentType: file.contentType, url: uri };
  return {
    key: uri, name: file.name, contentType: file.contentType, kind: kindOf(file.contentType, file.name), transient: file.transient,
    // Seen or shared before: the copy on the phone, which plays offline too.
    source: keptFile(id) ? { uri: keptFile(id)! } : { uri, headers: { authorization: `Bearer ${server.key}` } },
    local: (signal) => fetchFile(server, ref, signal),
  };
}

/** A short name for a text, the same each time (FNV-1a, twice over). */
function nameOf(text: string): string {
  let a = 0x811c9dc5, b = 0x1000193;
  for (let i = 0; i < text.length; i++) { a = Math.imul(a ^ text.charCodeAt(i), 0x01000193); b = Math.imul(b ^ text.charCodeAt(i), 0x5bd1e995); }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

/** A reply's visual (lib/visual.ts), as the picture Perry draws of it; null when it is too long to ask for. */
export function visualItem(server: Server, spec: string, dark: boolean): MediaItem | null {
  const encoded = encodeVisual(spec);
  if (!encoded) return null;
  const url = `${server.url.replace(/\/+$/, "")}/api/media/visual?width=390&dark=${dark ? 1 : 0}&spec=${encoded}`;
  const ref = { id: `visual-${nameOf(url)}`, name: `${visualTitle(spec)}.png`, contentType: "image/png", url };
  const kept = keptFile(ref.id);
  return {
    key: ref.id, name: ref.name, contentType: ref.contentType, kind: "image",
    source: kept ? { uri: kept } : { uri: url, headers: { authorization: `Bearer ${server.key}` } }, local: (signal) => fetchFile(server, ref, signal),
  };
}

/** A Library file: shown from the phone's copy when it has one, else from Perry. */
export function libraryItem(server: Server, file: { id: string; name: string; contentType: string; size?: number }, info?: () => void): MediaItem {
  const kept = keptFile(file.id);
  const ref = { id: file.id, name: file.name, contentType: file.contentType };
  return {
    key: `library-${file.id}`, name: file.name, contentType: file.contentType, kind: kindOf(file.contentType, file.name), size: file.size,
    source: kept ? { uri: kept } : imageSource(server, file.id), local: (signal) => fetchFile(server, ref, signal), info,
  };
}

type Shown = { items: MediaItem[]; index: number; at: number };
let shown: Shown | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };

/** Opens the viewer on `items`, at `index`. */
export function openMedia(items: MediaItem[], index: number) {
  if (!items.length) return;
  shown = { items, index: Math.max(0, Math.min(index, items.length - 1)), at: Date.now() };
  emit();
}

export function closeMedia() {
  if (!shown) return;
  shown = null;
  emit();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const read = () => shown;

export function useShownMedia(): Shown | null {
  return useSyncExternalStore(subscribe, read, read);
}

/** "1:05", "12:00", "1:02:03". */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
