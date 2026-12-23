import type { NextRequest } from "next/server";
import { MAX_VISUAL_CHARS } from "@/lib/visual";
import { drawVisual } from "@/server/visual";
import { busyResponse, requestSlotInLine } from "@/server/request-limits";
import { dashboardKey, query } from "../store";

/**
 * A reply's visual as a picture, for the phone app (lib/visual.ts). The spec is in the address, so nothing of the
 * owner's is read: only a key Perry knows gets an answer, and the same address is always the same picture.
 */
export async function GET(request: NextRequest) {
  const key = await dashboardKey(request);
  if (!key) return new Response("Unlock the dashboard first.", { status: 401 });
  // Checks the key as any chat's file does; there is no attachment by this name.
  try { await query("media:localAttachment", { key, id: "visual" }); } catch { return new Response("Wrong dashboard key.", { status: 403 }); }
  const params = request.nextUrl.searchParams;
  const encoded = params.get("spec") ?? "";
  const width = Math.round(Number(params.get("width")));
  if (!encoded || encoded.length > MAX_VISUAL_CHARS || !(width >= 240 && width <= 1000)) return new Response("Bad request", { status: 400 });
  const release = await requestSlotInLine("visual", request.signal);
  if (request.signal.aborted) {
    release?.();
    return new Response(null, { status: 499 });
  }
  if (!release) return busyResponse("visual");
  try {
    const picture = await drawVisual(Buffer.from(encoded, "base64url").toString("utf8"), { width, dark: params.get("dark") === "1" });
    if (!picture) return new Response("Nothing to draw", { status: 422 });
    return new Response(new Uint8Array(picture), { headers: { "Content-Type": "image/png", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400", Vary: "Cookie, Sec-Fetch-Site" } });
  } catch (error) {
    console.error(`Could not draw a visual: ${String(error)}`);
    return new Response("Could not draw this", { status: 422 });
  } finally {
    release();
  }
}
