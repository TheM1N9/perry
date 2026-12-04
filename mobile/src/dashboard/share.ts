/** A file from the dashboard, out through the share sheet (E57): save it, send it on, open it elsewhere. */
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

/** How long a shared file is left after its share sheet closes, for the app it went to, which may still be reading it. */
const KEEP_MS = 24 * 60 * 60_000;

/** Folders whose share sheet is still open: never cleaned up, however long it stays open. Emptied as each closes. */
const active = new Set<string>();

export async function shareFile({ name, mime, data }: { name: string; mime: string; data: string }) {
  const root = new Directory(Paths.cache, "perry-share");
  root.create({ intermediates: true, idempotent: true });
  // A folder for each file, named by when it was made: another download never replaces or removes one in use.
  for (const old of root.list()) {
    if (old instanceof Directory && !active.has(old.name) && Date.now() - Number(old.name.split("-")[0]) > KEEP_MS) old.delete();
  }
  const folder = new Directory(root, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  folder.create();
  active.add(folder.name);
  try {
    const file = new File(folder, name);
    await file.write(data, { encoding: "base64" });
    await Sharing.shareAsync(file.uri, { dialogTitle: name, ...(mime ? { mimeType: mime.split(";")[0] } : {}) });
  } finally {
    active.delete(folder.name);
  }
}
