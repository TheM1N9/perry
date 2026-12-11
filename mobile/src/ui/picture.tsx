/**
 * Perry's picture view: expo-image with Tailwind classes. Unlike React Native's `Image` it keeps a disk cache (so a
 * photo or thumbnail seen once is not fetched again), decodes at the size it is drawn, and in a recycled list takes
 * a `recyclingKey` so a reused row drops the old picture at once. The pictures behind a pairing are removed with
 * it: unpairing clears both caches (`app/(paired)/_layout.tsx`).
 */
import { Image } from "expo-image";
import { withUniwind } from "uniwind";

export const Picture = withUniwind(Image);

/** Everything the caches kept of the pictures, for unpairing. */
export function clearPictureCaches() {
  void Image.clearMemoryCache();
  void Image.clearDiskCache();
}
