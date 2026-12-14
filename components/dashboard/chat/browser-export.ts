import { browserExport, exportEntryLimit, exportLimit, webAddress, type BrowserExport } from "@/lib/browser-export";

/** Parse the selected export locally. Never render the HTML or send the raw file. */
export async function readBrowserExport(file: File): Promise<BrowserExport> {
  if (file.size > exportLimit) throw new Error("Choose an export smaller than 16 MB.");
  const text = await file.text();
  const invalid = "Choose a bookmarks HTML file or Safari history JSON with at least one web address.";
  const tooMany = "Choose an export with up to 100,000 entries.";
  const kind = /\.json$/i.test(file.name) ? "history" : "bookmarks";
  const items = [];
  if (kind === "history") {
    let history;
    try { history = JSON.parse(text)?.history; } catch { throw new Error(invalid); }
    if (!Array.isArray(history)) throw new Error(invalid);
    if (history.length > exportEntryLimit) throw new Error(tooMany);
    for (const item of history) if (typeof item?.url === "string" && webAddress(item.url)) items.push(item);
  } else {
    // Template contents stay inert, including images and scripts in untrusted exports.
    const template = document.createElement("template");
    template.innerHTML = text;
    const links = template.content.querySelectorAll("dl a[href]");
    if (links.length > exportEntryLimit) throw new Error(tooMany);
    const encoder = new TextEncoder();
    // Each folder heading gets its own number, so same-named sibling folders stay apart.
    const ids = new Map<Element, number>();
    // `<DT><H3>Folder</H3><DD>Description<DL>`: the description puts the list inside a DD after the folder's DT.
    const headingOf = (list: Element) => {
      const before = list.previousElementSibling;
      if (before?.matches("h3")) return before;
      return list.parentElement?.matches("dd") ? list.parentElement.previousElementSibling?.querySelector(":scope > h3") ?? null : null;
    };
    let size = 0;
    for (const link of links) {
      const url = link.getAttribute("href")!;
      if (!webAddress(url)) continue;
      const folders: string[] = [], folderIds: number[] = [];
      let toolbar = false;
      for (let list = link.closest("dl"); list; list = list.parentElement?.closest("dl") ?? null) {
        const heading = headingOf(list);
        if (heading?.matches('h3[personal_toolbar_folder="true" i]')) { toolbar = true; break; }
        if (heading) {
          folders.unshift(heading.textContent ?? "");
          if (!ids.has(heading)) ids.set(heading, ids.size);
          folderIds.unshift(ids.get(heading)!);
        }
        if (folders.length > 64) throw new Error("Choose a bookmark tree up to 64 folders deep.");
      }
      const item = { url, title: link.textContent ?? "", folders, folderIds, toolbar };
      // A single folder name may be repeated in thousands of paths on the wire.
      size += encoder.encode(JSON.stringify(item)).byteLength + 1;
      // Leave room for the request around the items (action, identity), which the server's limit counts too.
      if (size > exportLimit - 64 * 1024) throw new Error("The converted bookmarks exceed 16 MB. Export fewer folders.");
      items.push(item);
    }
  }
  if (!items.length) throw new Error(invalid);
  const result = browserExport.safeParse({ kind, items });
  if (!result.success) throw new Error("This export contains invalid or oversized entries. Try a smaller export.");
  return result.data;
}
