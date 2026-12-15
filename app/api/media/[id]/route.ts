import type { NextRequest } from "next/server";
import { syncEngine } from "@/server/live";
import { dashboardKey, query, serveFile } from "../store";

/**
 * Serve a chat file from local uploads or storage. Only attachments a chat
 * references are served, only to the dashboard key's holder, and only media
 * types render inline (store.ts, serveFile).
 */
async function serve(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const key = await dashboardKey(request);
  if (!key) return new Response("Unlock the dashboard first.", { status: 401 });

  let attachment: { localPath: string; fileName: string; contentType: string; temporary?: boolean; remote?: boolean } | null;
  try {
    attachment = await query("media:localAttachment", { key, id });
  } catch {
    return new Response("Wrong dashboard key.", { status: 403 });
  }
  if (!attachment) return new Response("Not found", { status: 404 });
  // A file on another synced computer, outside Perry's folders: fetched from it while it is reachable.
  const path = attachment.remote ? await syncEngine()?.fetchMissing({ table: "chatAttachments", id }) : attachment.localPath;
  if (!path) return new Response("This file is on another of your computers, which is not reachable right now.", { status: 404 });
  const response = await serveFile(request, { path, fileName: attachment.fileName, contentType: attachment.contentType }, { preview: request.nextUrl.searchParams.has("preview") });
  if (attachment.temporary) response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const GET = serve;
export const HEAD = serve;
