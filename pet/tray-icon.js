import { nativeImage } from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { recordingTrayIcon } from "./meeting-notice.js";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The tray's icon. macOS takes a template image (black with see-through parts, trayTemplate.png and its @2x beside it):
 * the menu bar colours it for a light or dark bar and for the highlight. The Notetaker's recording state is the same head
 * with a dot, still black. Windows and Linux take the colour head (icon.png, icon@2x.png), with a red dot while recording.
 */
export function trayImage(recording) {
  if (process.platform === "darwin") {
    const image = nativeImage.createFromPath(join(HERE, recording ? "trayRecordingTemplate.png" : "trayTemplate.png"));
    image.setTemplateImage(true);
    return image;
  }
  const path = join(HERE, "icon.png");
  return recording ? recordingTrayIcon(path) : nativeImage.createFromPath(path);
}
