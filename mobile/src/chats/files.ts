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

/** A HEIC or HEIF photo, which Perry's engines and most computers cannot open, as a JPEG; anything else as it is. */
export async function compatible(file: LocalFile): Promise<LocalFile> {
  if (!HEIC.test(file.mime) && !HEIC.test(file.name)) return file;
  const image = await (await ImageManipulator.manipulate(file.uri).renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
  const name = file.name.replace(/\.hei[cf]$/i, "") + ".jpg";
  return { uri: image.uri, name, mime: "image/jpeg", size: await sizeOf(image.uri) };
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
