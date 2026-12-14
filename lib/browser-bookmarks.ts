import { webAddress } from "./browser-export";

export type Folder = { type: "folder"; name: string; children: Bookmark[] };
export type Bookmark = Folder | { type: "url"; name: string; url: string };
export const folder = (name: string): Folder => ({ type: "folder", name, children: [] });
export function emptyRoots() {
  return { bookmark_bar: folder("Bookmarks bar"), other: folder("Other bookmarks"), synced: folder("Mobile bookmarks") };
}
export type Roots = ReturnType<typeof emptyRoots>;

export const bookmarkReadError = "The import couldn't read the bookmarks. Export them as HTML and choose that file.";

/** Copy only display names, web addresses and the folder hierarchy, never sync metadata. */
export function parseChromiumBookmarks(text: string) {
  try {
    const input = JSON.parse(text);
    if (input.version !== 1 || !input.roots.bookmark_bar) throw new Error();
    const roots = emptyRoots();
    let count = 0;
    function copy(node: typeof input, target: Folder, depth: number) {
      if (depth > 64 || node.type !== "folder" || !Array.isArray(node.children)) throw new Error();
      for (const item of node.children) {
        if (typeof item.name !== "string") throw new Error();
        if (item.type === "url" && typeof item.url === "string") {
          if (!webAddress(item.url)) continue;
          target.children.push({ type: "url", name: item.name, url: item.url });
          count++;
        } else {
          const child = folder(item.name);
          copy(item, child, depth + 1);
          target.children.push(child);
        }
      }
    }
    for (const key of Object.keys(roots) as Array<keyof Roots>) {
      if (input.roots[key]) copy(input.roots[key], roots[key], 0);
    }
    return { roots, count };
  } catch { throw new Error(bookmarkReadError); }
}
