import { z } from "zod";
import { browserIdentity } from "./browser-protocol";

export const exportEntryLimit = 100_000;
export const exportLimit = 16 * 1024 * 1024;
export function webAddress(value: string) {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  } catch { return false; }
}

const page = z.object({ url: z.string().max(16384).refine(webAddress), title: z.string().max(8192).default("") });
export const browserExport = z.discriminatedUnion("kind", [
  // folderIds: which source folder each name is, so same-named siblings aren't merged. Without them, folders merge by name.
  z.object({ kind: z.literal("bookmarks"), items: z.array(page.extend({ toolbar: z.boolean().default(false), mobile: z.boolean().optional(), folders: z.array(z.string().max(1024)).max(64), folderIds: z.array(z.number().int().nonnegative()).max(64).optional() })
    .refine(item => !item.folderIds || item.folderIds.length === item.folders.length)).min(1).max(exportEntryLimit) }),
  z.object({ kind: z.literal("history"), items: z.array(page.extend({ time_usec: z.number().int().positive() })).min(1).max(exportEntryLimit) }),
]);
export type BrowserExport = z.infer<typeof browserExport>;
export const importFileRequest = z.object({ action: z.literal("importFile"), identity: browserIdentity, data: browserExport, confirmed: z.literal(true) });
export type ImportFileRequest = z.infer<typeof importFileRequest>;
