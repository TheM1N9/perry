/**
 * files.ts for checking the app in a browser: a file is fetched with the phone's key in a bearer header and kept as
 * an object URL (the newest few, each let go when it leaves), and Share downloads it, as a browser does. A browser
 * has no viewer to hand a file to.
 */
export type Server = { url: string; key: string };
export type FileRef = { id: string; name: string; contentType: string; url?: string };

/** The object URLs kept: the newest this many. */
const MAX_FILES = 12;

export function fileUrl(server: Server, id: string, download = false): string {
  return `${server.url.replace(/\/+$/, "")}/api/media/library/${encodeURIComponent(id)}${download ? "?download=1" : ""}`;
}

/** React Native Web's Image sends no headers, so a thumbnail can't load in a browser (as a chat's photos can't). */
export function imageSource(server: Server, id: string) {
  return { uri: fileUrl(server, id), headers: { authorization: `Bearer ${server.key}` } };
}

/** id → object URL, oldest first. */
const kept = new Map<string, string>();

export function keptFile(id: string): string | null {
  return kept.get(id) ?? null;
}

export async function fetchFile(server: Server, file: FileRef, signal: AbortSignal): Promise<string> {
  const have = kept.get(file.id);
  if (have) return have;
  const response = await fetch(file.url ?? fileUrl(server, file.id, true), { headers: { authorization: `Bearer ${server.key}` }, signal });
  if (!response.ok) throw new Error((await response.text().catch(() => "")) || `Perry answered ${response.status}.`);
  const blob = await response.blob();
  signal.throwIfAborted();
  // Another fetch of it finished first: that copy, and no second one to let go of.
  const raced = kept.get(file.id);
  if (raced) return raced;
  const url = URL.createObjectURL(new Blob([blob], { type: file.contentType }));
  kept.set(file.id, url);
  while (kept.size > MAX_FILES) {
    const [oldest, old] = kept.entries().next().value!;
    kept.delete(oldest);
    URL.revokeObjectURL(old);
  }
  return url;
}

export function forgetFile(id: string) {
  const url = kept.get(id);
  if (url) URL.revokeObjectURL(url);
  kept.delete(id);
}

export function clearFiles() {
  for (const url of kept.values()) URL.revokeObjectURL(url);
  kept.clear();
}

export async function shareFile(server: Server, file: FileRef, signal: AbortSignal, onShown?: () => void) {
  const url = await fetchFile(server, file, signal);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  onShown?.();
}

export async function openFile(_uri: string, _file: FileRef): Promise<boolean> {
  return false;
}

export const OPENS_FILES = false;
