/**
 * Perry's own media in a reply's words, as the dashboard finds it (components/dashboard/chat/markdown.tsx): a picture
 * or link to a file on the computer is one of the chat's files (dashboard.getChatFiles: what its runs made and what was
 * sent in it, each with the media server's address), or Perry's media address itself. A run of pictures alone on their
 * lines (a carousel's slides, one after another) becomes one collage, a video, sound or document linked alone on its
 * line a tile, player or chip, and every photo, video and sound in the reply, in reading order, is one list for the
 * viewer. A picture from the web is left to the words (web-picture.tsx asks first), and a path that isn't one of the
 * chat's files stays a path.
 */
import type { Server } from "~/library/files";
import { hasVisual, splitVisuals, visualTitle } from "@/lib/visual";
import { chatItem, visualItem, type MediaItem } from "./media";

export type ChatFile = { path: string; url: string };
export type ReplyPart =
  | { type: "text"; markdown: string }
  | { type: "media"; items: MediaItem[] }
  | { type: "audio"; item: MediaItem }
  | { type: "doc"; item: MediaItem }
  /** A chart or calculator Perry drew: its picture, or only its title when it is too long to ask for. */
  | { type: "visual"; title: string; item: MediaItem | null };
export type Reply = { parts: ReplyPart[]; media: MediaItem[]; byHref: Map<string, MediaItem> };

/** Perry's own pages: a link to one is no file. */
const PAGES = new Set(["chat", "todos", "projects", "library", "settings", "work", "brain", "notes", "apps", "inbox", "welcome", "pet",
  "keys", "setup", "connectors", "skills", "computer", "activity", "api", "meetings"]);

const TYPES: Array<[RegExp, string]> = [
  [/\.jpe?g$/i, "image/jpeg"], [/\.png$/i, "image/png"], [/\.gif$/i, "image/gif"], [/\.webp$/i, "image/webp"], [/\.hei[cf]$/i, "image/heic"],
  [/\.(mp4|m4v)$/i, "video/mp4"], [/\.mov$/i, "video/quicktime"], [/\.webm$/i, "video/webm"],
  [/\.m4a$/i, "audio/mp4"], [/\.mp3$/i, "audio/mpeg"], [/\.wav$/i, "audio/wav"], [/\.aac$/i, "audio/aac"], [/\.ogg$/i, "audio/ogg"],
  [/\.pdf$/i, "application/pdf"],
];
const typeOf = (name: string) => TYPES.find(([test]) => test.test(name))?.[1] ?? "application/octet-stream";
const slashes = (path: string) => path.replace(/\\/g, "/");

/** Where a link to a file on the computer points, or null for a web address or one of Perry's pages. */
function filePath(href: string): string | null {
  if (/^file:/i.test(href)) href = href.replace(/^file:\/\/(?:localhost)?/i, "").replace(/^\/([a-zA-Z]:)/, "$1");
  else if (/^[a-zA-Z][\w+.-]+:/.test(href) || href.startsWith("#") || href.startsWith("//")) return null;
  else if (href.startsWith("/") && PAGES.has(href.slice(1).split(/[/?#]/)[0]!)) return null;
  try { href = decodeURI(href); } catch { /* A malformed escape: as written. */ }
  return href.replace(/#L?\d+(?:-L?\d+)?$/, "").replace(/:\d+(?::\d+)?$/, "") || null;
}

/** The chat's file at that path: the same path, or for a relative one, the newest whose path ends with it. */
function chatFile(files: readonly ChatFile[], path: string): ChatFile | undefined {
  const want = slashes(path);
  const exact = files.find((file) => slashes(file.path) === want);
  if (exact || /^(?:[a-zA-Z]:)?\//.test(want)) return exact;
  const tail = `/${want.replace(/^(?:~|\.)?\//, "").replace(/^(?:\.\.\/)+/, "")}`;
  return files.find((file) => slashes(file.path).endsWith(tail));
}

/** The file a link or picture in a reply is, when it is one of Perry's. */
export function resolveHref(href: string, files: readonly ChatFile[], server: Server, picture = false): MediaItem | null {
  const clean = href.trim().replace(/^<|>$/g, "");
  // Perry's media address itself.
  const own = /^(?:https?:\/\/[^/]+)?(\/api\/media\/[^\s?#]+)/.exec(clean);
  if (own && (!/^https?:/i.test(clean) || clean.startsWith(server.url.replace(/\/+$/, "")))) {
    const last = own[1]!.split("/").pop() ?? "file";
    let name = last;
    try { name = decodeURIComponent(last); } catch { /* A malformed escape: as written. */ }
    // Its address doesn't say what it is: in a picture's place it is a picture, else the phone's preview finds out.
    const type = typeOf(name);
    return chatItem(server, { url: own[1]!, name, contentType: type === "application/octet-stream" && picture ? "image/*" : type });
  }
  const path = filePath(clean);
  const file = path ? chatFile(files, path) : undefined;
  if (!file) return null;
  const name = slashes(file.path).split("/").pop() || "file";
  // The address without `?preview` (for a PDF or text shown in a browser): the same picture the attachment is, from the same cache.
  return chatItem(server, { url: file.url.replace(/\?preview$/, ""), name, contentType: typeOf(name) });
}

const IMAGE = /!\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const LINK = /(?<!!)\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const LINK_LINE = /^\s*(?:[-*+]\s+)?\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+"[^"]*")?\s*\)\s*$/;
const BARE_LINE = /^\s*(?:[-*+]\s+)?`?((?:file:\/\/|~\/|\.{1,2}\/|\/|[a-zA-Z]:[\\/])[^\s`]+)`?\s*$/;
const FENCE = /^\s*(```|~~~)/;
const VIEWABLE = new Set(["image", "video", "audio"]);

/** The reply cut into words, visuals and Perry's media, and that media in reading order. Null when it has none: the words as they are. */
export function splitReply(markdown: string, files: readonly ChatFile[], server: Server, dark: boolean): Reply | null {
  if (!hasVisual(markdown)) return splitMedia(markdown, files, server);
  const reply: Reply = { parts: [], media: [], byHref: new Map() };
  for (const piece of splitVisuals(markdown)) {
    if (piece.type === "visual") {
      const item = visualItem(server, piece.spec, dark);
      reply.parts.push({ type: "visual", title: visualTitle(piece.spec), item });
      if (item && !reply.media.some((had) => had.key === item.key)) reply.media.push(item);
      continue;
    }
    const words = splitMedia(piece.text, files, server);
    if (!words) { reply.parts.push({ type: "text", markdown: piece.text }); continue; }
    reply.parts.push(...words.parts);
    for (const item of words.media) if (!reply.media.some((had) => had.key === item.key)) reply.media.push(item);
    for (const [href, item] of words.byHref) reply.byHref.set(href, item);
  }
  return reply;
}

function splitMedia(markdown: string, files: readonly ChatFile[], server: Server): Reply | null {
  if (!/\]\(|\/|\\/.test(markdown)) return null;
  const parts: ReplyPart[] = [];
  const media: MediaItem[] = [];
  const byHref = new Map<string, MediaItem>();
  const seen = new Map<string, MediaItem>();
  const take = (href: string, picture = false): MediaItem | null => {
    const known = byHref.get(href);
    if (known) return known;
    const item = resolveHref(href, files, server, picture);
    if (!item) return null;
    // One file named twice is one page in the viewer.
    const same = seen.get(item.key) ?? item;
    seen.set(item.key, same);
    byHref.set(href, same);
    if (VIEWABLE.has(same.kind) && !media.includes(same)) media.push(same);
    return same;
  };
  let text: string[] = [];
  let run: MediaItem[] = [];
  let found = false;
  const flushText = () => {
    // Blank lines between pictures don't end their run; anything else does.
    if (text.some((line) => line.trim())) {
      if (run.length) { parts.push({ type: "media", items: run }); run = []; }
      parts.push({ type: "text", markdown: text.join("\n") });
    }
    text = [];
  };
  const flushRun = () => { if (run.length) { parts.push({ type: "media", items: run }); run = []; } };
  // One file twice in a run is one tile.
  const addToRun = (item: MediaItem) => { if (!run.includes(item)) run.push(item); };
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced;
    if (fenced || FENCE.test(line)) { text.push(line); continue; }
    // Pictures alone on their line, every one of them Perry's.
    const pictures = [...line.matchAll(IMAGE)].map((match) => match[1]!);
    if (pictures.length && !line.replace(IMAGE, "").trim()) {
      const items = pictures.map((href) => take(href, true));
      if (items.every((item): item is MediaItem => item !== null && (item.kind === "image" || item.kind === "video"))) {
        flushText();
        items.forEach(addToRun);
        found = true;
        continue;
      }
    }
    // A link or a path alone on its line, to one of Perry's files.
    const alone = LINK_LINE.exec(line)?.[1] ?? BARE_LINE.exec(line)?.[1];
    const item = alone ? take(alone) : null;
    if (item) {
      found = true;
      if (item.kind === "image" || item.kind === "video") { flushText(); addToRun(item); continue; }
      flushText();
      flushRun();
      parts.push(item.kind === "audio" ? { type: "audio", item } : { type: "doc", item });
      continue;
    }
    if (!line.trim() && run.length && !text.length) continue;
    // Words, whose links to Perry's files open them; the media they link to joins the list in its place.
    for (const match of line.matchAll(LINK)) if (take(match[1]!)) found = true;
    text.push(line);
  }
  flushText();
  flushRun();
  return found ? { parts, media, byHref } : null;
}
