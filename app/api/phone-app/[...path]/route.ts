import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { phoneFile, phoneManifest, phoneUpdates } from "@/server/phone-app";

/**
 * The iPhone app's own updates, from the Perry it is paired with, in Expo's updates protocol
 * (https://docs.expo.dev/technical-specs/expo-updates-1/). Read with no key, as /api/version is: it is the app's public
 * code, the same for everyone, and the phone takes it for its signature, not for where it came from.
 *
 *   manifest        the update for the build of the app that asks, or 204 when there is none
 *   files/<sha256>  what it names, by addresses relative to the manifest's
 *   builds          the builds of the app there is an update for, so the app can say when it must be installed again
 */
const PROTOCOL = { "expo-protocol-version": "1", "expo-sfv-version": "0", "cache-control": "private, max-age=0" };

export async function GET(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path;
  if (path.length === 1 && path[0] === "manifest") {
    const found = request.headers.get("expo-platform") === "ios" ? await phoneManifest(request.headers.get("expo-runtime-version") ?? "") : null;
    return found
      ? new Response(new Uint8Array(found.body), { headers: { ...PROTOCOL, "content-type": "application/expo+json", "expo-signature": found.signature } })
      : new Response(null, { status: 204, headers: PROTOCOL });
  }
  if (path.length === 1 && path[0] === "builds") return Response.json({ ios: (await phoneUpdates())[0]?.builds ?? [] }, { headers: { "cache-control": "no-store" } });
  const file = path.length === 2 && path[0] === "files" ? await phoneFile(path[1]) : null;
  if (!file) return new Response(null, { status: 404 });
  const { size } = await stat(/*turbopackIgnore: true*/ file);
  // Next answers HEAD with this too, and never reads the body: an open file would stay open.
  return new Response(request.method === "HEAD" ? null : Readable.toWeb(createReadStream(/*turbopackIgnore: true*/ file)) as ReadableStream, {
    headers: { "content-type": "application/octet-stream", "content-length": String(size), "cache-control": "public, max-age=31536000, immutable" },
  });
}
