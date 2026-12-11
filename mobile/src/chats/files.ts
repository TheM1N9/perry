/** Files on the phone: their size, HEIC photos as JPEG (E37), and uploading one to an address from generateUploadUrl. */
import { File, Paths } from "expo-file-system";
import { fetch as expoFetch } from "expo/fetch";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { GONE, readUpload, type LocalFile, type Uploaded } from "./files.shared";

export type { LocalFile, Uploaded };

export async function sizeOf(uri: string): Promise<number> {
  try { return new File(uri).size ?? 0; } catch { return 0; }
}

const HEIC = /^image\/hei[cf]$|\.hei[cf]$/i;
/**
 * The longest side a photo is sent at, as T3 Code's phone app sends them (#9727): enough for a screenshot or a page to
 * be read, at a fraction of a 12 or 48 megapixel original's bytes, so it uploads in seconds over Tailscale.
 */
const PHOTO_MAX_SIDE = 2000;
/** What a photo larger than that is saved again as: its own format. A GIF or WebP, which may move, is sent as it is. */
const RESIZED: Record<string, SaveFormat> = { "image/jpeg": SaveFormat.JPEG, "image/jpg": SaveFormat.JPEG, "image/png": SaveFormat.PNG };

/**
 * A photo as it is sent: a HEIC or HEIF one, which Perry's engines and most computers cannot open, as a JPEG, and one
 * whose longest side (`size`, as the picker measured it) is over PHOTO_MAX_SIDE made that size, decoded at that size
 * so the full image is never held in memory. Anything else as it is. The picker's own copy goes once it is replaced.
 */
export async function compatible(file: LocalFile, size?: { width?: number; height?: number }): Promise<LocalFile> {
  const heic = HEIC.test(file.mime) || HEIC.test(file.name);
  const format = heic ? SaveFormat.JPEG : RESIZED[file.mime.toLowerCase()];
  const large = format !== undefined && Math.max(size?.width ?? 0, size?.height ?? 0) > PHOTO_MAX_SIDE;
  if (!heic && !large) return file;
  const context = ImageManipulator.manipulate(file.uri, large ? { maxWidth: PHOTO_MAX_SIDE, maxHeight: PHOTO_MAX_SIDE } : undefined);
  let rendered;
  let image;
  try {
    rendered = await context.renderAsync();
    image = await rendered.saveAsync({ format: format!, compress: format === SaveFormat.PNG ? 1 : 0.9 });
  } catch (error) {
    // Only a HEIC photo needs converting; one that could not be made smaller goes as it is.
    if (heic) throw error;
    return file;
  } finally {
    rendered?.release();
    context.release();
  }
  dropOwnCopy(file.uri);
  const name = heic ? file.name.replace(/\.hei[cf]$/i, "") + ".jpg" : file.name;
  return { uri: image.uri, name, mime: heic ? "image/jpeg" : file.mime, size: await sizeOf(image.uri) };
}

/**
 * Deletes a file the app made for itself, in its own cache: a picker's copy, a converted or resized photo, a voice
 * note, once nothing needs it. A file anywhere else is the owner's and stays.
 */
export function dropOwnCopy(uri: string) {
  const cache = Paths.cache.uri.replace(/\/?$/, "/");
  if (!uri.startsWith(cache)) return;
  try { const file = new File(uri); if (file.exists) file.delete(); } catch { /* Gone already, or the phone keeps it: its cache is cleared in time. */ }
}

/** A file picked before the app was installed again: iPhone moves the app's folder then, with its cache, and the file's address with it. */
export function moved(file: LocalFile): LocalFile {
  const inCache = /^file:\/\/.*\/Library\/Caches\/(.+)$/.exec(file.uri)?.[1];
  return inCache ? { ...file, uri: `${Paths.cache.uri.replace(/\/$/, "")}/${inCache}` } : file;
}

/** Whether a file picked earlier is still there: the phone clears its cache when it needs the room. */
export function onPhone(uri: string): boolean {
  try { return new File(uri).exists; } catch { return true; /* Not a path it can look at: the upload finds out. */ }
}

/** Throws only when the connection fails; an answer from Perry is returned. */
export async function uploadFile(url: string, file: LocalFile, signal: AbortSignal): Promise<Uploaded> {
  if (!onPhone(file.uri)) return GONE;
  let response;
  try {
    // expo-file-system's File is a Blob, which expo/fetch sends as the body.
    response = await expoFetch(url, { method: "POST", headers: { "content-type": file.mime }, body: new File(file.uri), signal, redirect: "error" });
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  }
  return await readUpload(response);
}
