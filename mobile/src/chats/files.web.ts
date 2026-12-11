/** files.ts for checking the app in a browser: the pickers and the recorder give blob: and data: addresses. */
import { GONE, readUpload, type LocalFile, type Uploaded } from "./files.shared";

export type { LocalFile, Uploaded };

export async function sizeOf(uri: string): Promise<number> {
  try { return (await (await fetch(uri)).blob()).size; } catch { return 0; }
}

/** A browser hands over what it can show; nothing to convert. */
export async function compatible(file: LocalFile, _size?: { width?: number; height?: number }): Promise<LocalFile> {
  return file;
}

/** A browser keeps no copies of its own to delete. */
export function dropOwnCopy(_uri: string) {}

/** A browser's addresses don't move. */
export const moved = (file: LocalFile) => file;

/** A blob: address may be from a page gone since, which only fetching it would tell. */
export const onPhone = (uri: string) => !uri.startsWith("blob:");

export async function uploadFile(url: string, file: LocalFile, signal: AbortSignal): Promise<Uploaded> {
  // A blob: address does not outlive the page that made it (a reload is the app closing).
  const body = await fetch(file.uri).then((local) => local.blob(), () => null);
  if (!body) return GONE;
  const response = await fetch(url, { method: "POST", headers: { "content-type": file.mime }, body, signal });
  return await readUpload(response);
}
