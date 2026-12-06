/**
 * Profile photos for People (convex/avatars.ts): the size they are kept at, what counts as one, and reading
 * one off the network without trusting its headers. Shared by Telegram (an action) and WhatsApp (server/whatsapp.ts).
 */

/** The most a kept photo, fetched or uploaded, may weigh: an avatar needs a few dozen kilobytes. */
export const PHOTO_LIMIT = 1024 * 1024;

/** What a photo's first bytes say it is: a JPEG, PNG or WebP, or null for anything else (an SVG never shows). */
export function photoType(bytes: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  return null;
}

/** A response's body, refused once it passes `limit` bytes, whatever its Content-Length said. */
export async function readCapped(response: Response, limit = PHOTO_LIMIT): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > limit || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error(response.body ? "That photo is too big." : "The photo was empty.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error("That photo is too big.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  return bytes;
}
