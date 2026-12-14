import { exportLimit, importFileRequest } from "@/lib/browser-export";
import { withBrowserView } from "@/convex/lib/browser";
import { authorizeBrowser, browserFailure } from "@/server/browser-api";
import { browserStatus } from "@/server/browser-host";
import { importBrowserFile } from "@/server/browser-import";

/** Only an authenticated local owner may send a parsed export. Keep the normal
 * control route's much smaller payload limit and never persist the upload. */
export async function POST(request: Request, peerAddress?: string) {
  try {
    const scope = request.headers.get("x-perry-chat") ?? "";
    const { importEnabled } = await authorizeBrowser(request, scope, peerAddress);
    if (!importEnabled) throw new Error("Open Perry locally to import browser data.");
    const length = Number(request.headers.get("content-length"));
    if (!length || length > exportLimit) return Response.json({ error: "The converted data exceeds 16 MB. Export fewer entries and try again." }, { status: 413 });
    const input = importFileRequest.parse(await request.json());
    const imported = await withBrowserView(scope, () => importBrowserFile(scope, input.identity, input.data));
    return Response.json({ imported, state: await browserStatus(scope, true) }, { headers: { "Cache-Control": "no-store, private" } });
  } catch (error) { return browserFailure(error); }
}
