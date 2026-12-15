import { z } from "zod";
import { ownerKey } from "@/server/session";
import { confirmCopy } from "@/server/browser-import-copy";

const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
const body = z.object({ nonce: z.string().regex(/^[0-9a-f]{64}$/), digest: z.string().regex(/^[0-9a-f]{64}$/) });

/**
 * Perry.app asks, before copying browser files, whether this service wrote that manifest (pet/browser-copy.js).
 * Only on this computer, with the owner key, and each request is confirmed once.
 */
export async function POST(request: Request, peerAddress?: string) {
  // Next adds x-forwarded-for itself (the socket's own address), so it is always there. Every hop must be this computer.
  const forwarded = request.headers.get("x-forwarded-for")?.split(",").map((value) => value.trim()) ?? [];
  if (!peerAddress || !local.includes(peerAddress) || !forwarded.every((address) => local.includes(address)) || !ownerKey(request)) return Response.json({ ok: false }, { status: 403 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  return parsed.success && confirmCopy(parsed.data.nonce, parsed.data.digest) ? Response.json({ ok: true }) : Response.json({ ok: false }, { status: 404 });
}
