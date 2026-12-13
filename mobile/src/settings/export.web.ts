// The phone preview needs a streaming file destination for large archives.
type Picker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
const pick = (globalThis as { showSaveFilePicker?: Picker }).showSaveFilePicker;
export const canExport = !!pick;

export function clearExports() { /* The browser keeps no app copy. */ }

export async function exportData(server: { url: string; key: string }, signal: AbortSignal) {
  if (!pick) return;
  let file: FileSystemFileHandle;
  try {
    file = await pick.call(globalThis, { suggestedName: "Perry.zip" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    throw error;
  }
  const response = await fetch(server.url.replace(/\/+$/, "") + "/api/export", {
    headers: { authorization: "Bearer " + server.key }, signal,
  });
  if (!response.ok || !response.body) throw new Error("Export unavailable");
  try {
    await response.body.pipeTo(await file.createWritable(), { signal });
  } finally {
    if (!response.body.locked) await response.body.cancel().catch(() => {});
  }
}
