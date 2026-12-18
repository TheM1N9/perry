/**
 * A Library file's bytes on the phone. They come from Perry's own address (`/api/media/library/<id>`, the route the
 * dashboard's previews and downloads use), with this phone's key in a bearer header, as a chat's photos do
 * (src/chats/feed.tsx): never in the address, never to anywhere else.
 *
 * A file is downloaded to view, open or share it, into the app's cache (`perry-library/<id>/<its name>`), so a second
 * look works offline (the grid's tile too) and its name reaches the app it is shared to. The cache keeps the newest
 * few, within a size cap, and is emptied on unpairing; a file deleted from the Library leaves it too. Each download
 * stops when nothing waits for it any more (its page closed mid-download). `files.web.ts` is the browser's.
 */
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

export type Server = { url: string; key: string };
/** `url`: where to download it from when it isn't a Library file (a chat's attachment, `chat-<id>`), with the same key. */
export type FileRef = { id: string; name: string; contentType: string; url?: string };

/** The downloads kept: at most this many files, and this many bytes, the newest first. */
const MAX_FILES = 30;
const MAX_BYTES = 150 * 1024 * 1024;

const root = () => new Directory(Paths.cache, "perry-library");

/** Where Perry serves the file: `download` asks for the bytes as they are, never shown inline. */
export function fileUrl(server: Server, id: string, download = false): string {
  return `${server.url.replace(/\/+$/, "")}/api/media/library/${encodeURIComponent(id)}${download ? "?download=1" : ""}`;
}

/** What an image needs to load from Perry: its address and the phone's key. */
export function imageSource(server: Server, id: string) {
  return { uri: fileUrl(server, id), headers: { authorization: `Bearer ${server.key}` } };
}

/** A name that stays inside its folder, at most 120 characters, cut before its extension so the kind still shows. */
function safeName(name: string): string {
  const clean = name.replace(/[/\\:\0]/g, "_").replace(/^\.+/, "") || "file";
  if (clean.length <= 120) return clean;
  const dot = clean.lastIndexOf(".");
  const ext = dot > 0 && clean.length - dot <= 16 ? clean.slice(dot) : "";
  return clean.slice(0, 120 - ext.length) + ext;
}

/**
 * What is downloaded, folder name → file: read from the cache once, then kept up to date by each download, eviction
 * and deletion, so a tile can ask without reading the disk. It holds no more than the cache does.
 */
let index: Map<string, string> | null = null;
function downloaded(): Map<string, string> {
  if (index) return index;
  index = new Map();
  try {
    for (const folder of root().exists ? root().list() : []) {
      if (!(folder instanceof Directory)) continue;
      const file = folder.list().find((entry): entry is File => entry instanceof File);
      if (file?.exists && file.size > 0) index.set(folder.name, file.uri);
    }
  } catch {
    // The cache can't be read: as if nothing were kept.
  }
  return index;
}

/** The file's copy on this phone, already downloaded, or null (while it is still downloading, too). */
export function keptFile(id: string): string | null {
  if (flights.has(id)) return null;
  return downloaded().get(safeName(id)) ?? null;
}

type Flight = { promise: Promise<string>; controller: AbortController; waiting: number };
/** Downloads under way, one per file; each leaves when it ends. */
const flights = new Map<string, Flight>();

const stopped = () => Object.assign(new Error("Stopped."), { name: "AbortError" });

/** The file on this phone, downloaded first when it isn't yet. Rejects when `signal` aborts. */
export function fetchFile(server: Server, file: FileRef, signal: AbortSignal): Promise<string> {
  const kept = keptFile(file.id);
  // The system may have cleared its cache since: then it is downloaded again.
  if (kept && new File(kept).exists) return Promise.resolve(kept);
  if (kept) downloaded().delete(safeName(file.id));
  if (signal.aborted) return Promise.reject(stopped());
  let flight = flights.get(file.id);
  // One stopped a moment ago (its page closed) is still ending: a new one starts once it has cleared its folder.
  const ending = flight?.controller.signal.aborted ? flight.promise.then(() => {}, () => {}) : Promise.resolve();
  if (flight?.controller.signal.aborted) flight = undefined;
  if (!flight) {
    const controller = new AbortController();
    const promise = ending.then(() => {
      if (controller.signal.aborted) throw stopped();
      return download(server, file, controller.signal);
    }).finally(() => {
      if (flights.get(file.id)?.controller === controller) flights.delete(file.id);
    });
    flight = { controller, promise, waiting: 0 };
    flights.set(file.id, flight);
  }
  const current = flight;
  current.waiting += 1;
  return new Promise<string>((resolve, reject) => {
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      signal.removeEventListener("abort", onAbort);
      current.waiting -= 1;
    };
    const onAbort = () => {
      leave();
      // Nothing else waits for it: the download stops.
      if (current.waiting === 0) current.controller.abort();
      reject(stopped());
    };
    signal.addEventListener("abort", onAbort);
    current.promise.then((uri) => { if (!left) { leave(); resolve(uri); } }, (error: unknown) => { if (!left) { leave(); reject(error); } });
  });
}

async function download(server: Server, file: FileRef, signal: AbortSignal): Promise<string> {
  const folder = new Directory(root(), safeName(file.id));
  try {
    folder.create({ intermediates: true, idempotent: true });
    const saved = await File.downloadFileAsync(file.url ?? fileUrl(server, file.id, true), new File(folder, safeName(file.name)), {
      headers: { authorization: `Bearer ${server.key}` }, idempotent: true, signal,
    });
    downloaded().set(safeName(file.id), saved.uri);
    evict(file.id);
    return saved.uri;
  } catch (error) {
    // Half a file is no file.
    downloaded().delete(safeName(file.id));
    try { if (folder.exists) folder.delete(); } catch { /* Gone already. */ }
    throw error;
  }
}

/** Keeps the newest downloads within the caps; `keep` (the one just made) counts toward them but always stays. */
function evict(keep: string) {
  try {
    const kept = safeName(keep);
    const folders = root().list().filter((entry): entry is Directory => entry instanceof Directory && (entry.name === kept || !flights.has(entry.name)))
      .map((folder) => {
        const file = folder.list().find((entry): entry is File => entry instanceof File);
        return { folder, size: file?.size ?? 0, at: file?.modificationTime ?? 0 };
      })
      .sort((a, b) => b.at - a.at);
    let count = 0;
    let bytes = 0;
    for (const { folder, size } of folders) {
      count += 1;
      bytes += size;
      if (folder.name !== kept && (count > MAX_FILES || bytes > MAX_BYTES)) {
        folder.delete();
        downloaded().delete(folder.name);
      }
    }
  } catch {
    // The cache can't be read: the system clears it in time.
  }
}

/** Deleted from the Library: its copy on the phone goes too. */
export function forgetFile(id: string) {
  flights.get(id)?.controller.abort();
  downloaded().delete(safeName(id));
  try { const folder = new Directory(root(), safeName(id)); if (folder.exists) folder.delete(); } catch { /* Not kept. */ }
}

/** Unpaired: every download stops and every copy goes. */
export function clearFiles() {
  for (const flight of flights.values()) flight.controller.abort();
  flights.clear();
  index = new Map();
  try { const folder = root(); if (folder.exists) folder.delete(); } catch { /* Nothing kept. */ }
}

/** The file out through the share sheet, downloaded first when it isn't yet. */
export async function shareFile(server: Server, file: FileRef, signal: AbortSignal, onShown?: () => void) {
  const uri = await fetchFile(server, file, signal);
  if (!(await Sharing.isAvailableAsync())) throw new Error("This phone can't share files.");
  // The share sheet answers only once it closes; onShown says it is going up.
  const shown = Sharing.shareAsync(uri, { dialogTitle: file.name, mimeType: file.contentType.split(";")[0] });
  onShown?.();
  await shown;
}

/** Opens the file in the phone's own viewer (Quick Look on an iPhone, the app that opens it on Android), when it has one. */
export async function openFile(uri: string, file: FileRef): Promise<boolean> {
  const local = new File(uri);
  const mimeType = file.contentType.split(";")[0];
  if (!(await local.canPreview({ mimeType }).catch(() => false))) return false;
  await local.preview({ title: file.name, mimeType });
  return true;
}

/** This build can open a file in a viewer of the phone's (a browser can't). */
export const OPENS_FILES = true;
