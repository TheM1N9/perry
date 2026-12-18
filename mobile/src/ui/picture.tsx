/**
 * Perry's picture view: expo-image with Tailwind classes. Unlike React Native's `Image` it keeps a disk cache (so a
 * photo or thumbnail seen once is not fetched again), decodes at the size it is drawn, and in a recycled list takes
 * a `recyclingKey` so a reused row drops the old picture at once. The pictures behind a pairing are removed with
 * it: unpairing clears both caches (`app/(paired)/_layout.tsx`).
 */
import { Image } from "expo-image";
import { Platform } from "react-native";
import { withUniwind } from "uniwind";

// Capped, for an app left open for days with chats full of photos: decoded pictures in memory (the system also empties
// it when memory runs low) and downloaded ones on disk, the oldest going first. Android's Glide caches are capped already.
if (Platform.OS === "ios") Image.configureCache({ maxMemoryCost: 96 * 1024 * 1024, maxDiskSize: 300 * 1024 * 1024 });

export const Picture = withUniwind(Image);

/** Everything the caches kept of the pictures, for unpairing. */
export function clearPictureCaches() {
  void Image.clearMemoryCache();
  void Image.clearDiskCache();
}
