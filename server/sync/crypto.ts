import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Everything two synced computers say to each other is sealed with AES-256-GCM
 * under a key only they hold (failure-cases.md, 15): while pairing, the one-time
 * code's 256-bit secret; after, the pair's own secret. So plain HTTP on a home
 * network carries nothing readable, and a request changed on the way, or meant
 * for another purpose (the `aad`: what it is, from whom, to whom), fails to open.
 */

export class SealError extends Error { override name = "SealError"; }

export function keyFrom(secret: string, purpose: "pair" | "link"): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "base64url"), Buffer.from("perry-sync-v1"), Buffer.from(purpose), 32));
}

export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function sealBytes(key: Buffer, bytes: Uint8Array, aad: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function openBytes(key: Buffer, sealed: Uint8Array, aad: string): Buffer {
  try {
    if (sealed.length < 28) throw new Error();
    const data = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
    const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
  } catch {
    throw new SealError("This message could not be opened with this computer's sync key.");
  }
}

export const seal = (key: Buffer, value: unknown, aad: string) => sealBytes(key, Buffer.from(JSON.stringify(value)), aad);
export const open = <T>(key: Buffer, sealed: Uint8Array, aad: string): T => JSON.parse(openBytes(key, sealed, aad).toString("utf8")) as T;
