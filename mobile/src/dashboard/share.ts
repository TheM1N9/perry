/** A file from the dashboard, out through the share sheet (E57): save it, send it on, open it elsewhere. */
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

export async function shareFile({ name, mime, data }: { name: string; mime: string; data: string }) {
  // One folder, emptied each time: the app a file went to may still be reading it, so it goes with the next one.
  const folder = new Directory(Paths.cache, "perry-share");
  if (folder.exists) folder.delete();
  folder.create();
  const file = new File(folder, name);
  await file.write(data, { encoding: "base64" });
  await Sharing.shareAsync(file.uri, { dialogTitle: name, ...(mime ? { mimeType: mime.split(";")[0] } : {}) });
}
