import { Platform } from "react-native";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

/** A share may outlive the chooser on Android, but must not outlive the pairing. */
export function clearExports() {
  if (Platform.OS === "web") return;
  try {
    const dir = new Directory(Paths.cache, "exports");
    if (dir.exists) dir.delete();
  } catch { /* The cache may already be gone. */ }
}

/** Native download goes straight to disk, including over Anywhere. */
export async function exportData(server: { url: string; key: string }, signal: AbortSignal) {
  const dir = new Directory(Paths.cache, "exports");
  dir.create({ idempotent: true });
  // Android's chooser can return before the recipient opens the content URI.
  // Leave completed shares in app-private cache and evict old ones next time.
  const now = Date.now();
  for (const old of dir.list()) {
    if (old instanceof File && (old.modificationTime ?? now) < now - 86_400_000) old.delete();
  }
  const file = new File(dir, "Perry-" + now + ".zip");
  let shared = false;
  try {
    await File.downloadFileAsync(server.url.replace(/\/+$/, "") + "/api/export", file, {
      headers: { authorization: "Bearer " + server.key }, signal,
    });
    if (signal.aborted) return;
    await Sharing.shareAsync(file.uri, { dialogTitle: "Export your data", mimeType: "application/zip" });
    shared = true;
  } finally {
    if ((!shared || Platform.OS !== "android") && file.exists) file.delete();
  }
}
