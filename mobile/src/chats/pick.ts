/** Photos, the camera and files for a message, with the limits said before anything is uploaded (E34). */
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { compatible, sizeOf, type LocalFile } from "./files";

/** As the dashboard's composer: 10 files a message, 50 MB each (dashboard.registerAttachment). */
export const MAX_FILES = 10;
export const MAX_BYTES = 50 * 1024 * 1024;

export type Picked = { files: LocalFile[]; problem?: string };

const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/** What fits beside the files already in the message, and why the rest does not. */
export function admit(existing: LocalFile[], added: LocalFile[]): Picked {
  const tooBig = added.filter((file) => file.size > MAX_BYTES);
  const empty = added.filter((file) => file.size === 0);
  const usable = added.filter((file) => file.size > 0 && file.size <= MAX_BYTES);
  const room = Math.max(0, MAX_FILES - existing.length);
  const left = usable.length - room;
  const problems = [
    tooBig.length ? `${tooBig.map((file) => file.name).join(", ")} ${tooBig.length === 1 ? "is" : "are"} over the ${megabytes(MAX_BYTES)} limit.` : "",
    empty.length ? `${empty.map((file) => file.name).join(", ")} ${empty.length === 1 ? "is" : "are"} empty.` : "",
    left > 0 ? `A message can have up to ${MAX_FILES} files, so ${left} ${left === 1 ? "was" : "were"} left out.` : "",
  ].filter(Boolean);
  return { files: usable.slice(0, room), ...(problems.length ? { problem: problems.join(" ") } : {}) };
}

/** A photo's `width` and `height` (the photo picker and camera give them; a file picked as a file has none, and is sent as it is). */
async function fromAsset(asset: { uri: string; fileName?: string | null; name?: string; mimeType?: string | null; fileSize?: number; size?: number; width?: number; height?: number }, fallbackName: string): Promise<LocalFile> {
  const name = asset.fileName ?? asset.name ?? fallbackName;
  const file: LocalFile = { uri: asset.uri, name, mime: asset.mimeType || "application/octet-stream", size: asset.fileSize ?? asset.size ?? await sizeOf(asset.uri) };
  return await compatible(file, { width: asset.width, height: asset.height });
}

const SETTINGS = "Allow it in the phone's Settings → Perry.";

export async function pickPhotos(existing: LocalFile[]): Promise<Picked> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images", "videos"],
    allowsMultipleSelection: true,
    selectionLimit: Math.max(1, MAX_FILES - existing.length),
    // iOS hands over a JPEG for a HEIC photo; compatible() converts any it did not.
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    quality: 1,
  });
  if (result.canceled) return { files: [] };
  return admit(existing, await Promise.all(result.assets.map((asset, index) => fromAsset(asset, `photo-${index + 1}.jpg`))));
}

export async function takePhoto(existing: LocalFile[]): Promise<Picked> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) return { files: [], problem: `Perry can't use the camera. ${SETTINGS}` };
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.9 });
  if (result.canceled) return { files: [] };
  return admit(existing, await Promise.all(result.assets.map((asset) => fromAsset(asset, "photo.jpg"))));
}

export async function pickFiles(existing: LocalFile[]): Promise<Picked> {
  const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return { files: [] };
  return admit(existing, await Promise.all(result.assets.map((asset, index) => fromAsset(asset, `file-${index + 1}`))));
}
