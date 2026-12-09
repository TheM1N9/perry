/** What files.ts and files.web.ts share. */
export type LocalFile = { uri: string; name: string; mime: string; size: number; voice?: true };

/** `status` is Perry's answer's; 410 when the file itself is no longer on the phone. */
export type Uploaded = { kind: "ok"; storageId: string } | { kind: "expired"; error: string } | { kind: "error"; error: string; status: number };

/** A file picked or recorded before the app was closed may have been cleared from the phone's cache since. */
export const GONE: Uploaded = { kind: "error", error: "This file is no longer on the phone. Remove the message and attach the file again.", status: 410 };

/** generateUploadUrl's address answers `{ storageId }`; 403 when it was used or has expired (an hour). */
export async function readUpload(response: { ok: boolean; status: number; json(): Promise<unknown> }): Promise<Uploaded> {
  const body = await response.json().catch(() => null) as { storageId?: string; error?: string } | null;
  if (response.ok && body?.storageId) return { kind: "ok", storageId: body.storageId };
  const error = body?.error ?? `The upload failed (${response.status}).`;
  return response.status === 403 ? { kind: "expired", error } : { kind: "error", error, status: response.status };
}
