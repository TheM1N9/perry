import { NextResponse, type NextRequest } from "next/server";
import { oldSettingsTab } from "@/lib/settings";

/**
 * Every page goes through here, for two things.
 *
 * Its Content-Security-Policy (issue #404), with a fresh nonce per page
 * (node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md):
 * Next.js puts the nonce on its own scripts, and with 'strict-dynamic' only
 * they and the scripts they load run, so markup injected into a page cannot
 * run a script. Styles stay 'unsafe-inline': React renders style attributes,
 * which a nonce cannot cover, and a style cannot run code. Images are Perry's
 * own, and the apps' logos from Composio: a picture's address can carry words
 * from a chat, so one from any other site is got by Perry when the owner asks
 * for it (convex/web.ts, picture). PostHog is the only other host the page
 * talks to. No upgrade-insecure-requests: Perry is opened
 * over plain HTTP on the LAN too.
 *
 * /settings, which is no page of its own: it opens on General, and the old
 * tabs' links (/settings?tab=…, from bookmarks, older pets and Perry's past
 * messages) land on the section their tab became, the query left behind.
 * A redirect in next.config.mjs would carry ?tab= along, and one from a page
 * comes once the page has begun, as a 200; here it is a plain 307.
 */
export function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === "/settings") {
    const query = request.nextUrl.searchParams;
    return NextResponse.redirect(new URL(oldSettingsTab(query.get("tab") ?? undefined, query.get("key") ?? undefined), request.url));
  }
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = contentSecurityPolicy(nonce);
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  return response;
}

function contentSecurityPolicy(nonce: string): string {
  // React uses eval in development only, to rebuild server error stacks.
  const dev = process.env.NODE_ENV === "development";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://logos.composio.dev",
    "media-src 'self' blob: data:",
    "font-src 'self' data:",
    "connect-src 'self' https://us.i.posthog.com https://us-assets.i.posthog.com",
    "worker-src 'self' blob:",
    "frame-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Pages only: not the API (its routes set their own headers), Next's static files, or files with an extension. */
export const config = { matcher: ["/((?!api/|_next/static|_next/image|.*\\.[A-Za-z0-9]+$).*)"] };
