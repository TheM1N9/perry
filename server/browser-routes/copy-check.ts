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
  if (!peerAddress || !local.includes(peerAddress) || request.headers.has("x-forwarded-for") || !ownerKey(request)) return Response.json({ ok: false }, { status: 403 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  return parsed.success && confirmCopy(parsed.data.nonce, parsed.data.digest) ? Response.json({ ok: true }) : Response.json({ ok: false }, { status: 404 });
}
