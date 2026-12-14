import { z } from "zod";
import { emptyRoots, folder, parseChromiumBookmarks, type Folder, type Roots } from "@/lib/browser-bookmarks";
import { browserExport, exportEntryLimit, exportLimit, webAddress, type BrowserExport } from "@/lib/browser-export";

export const macBrowsers = ["Google Chrome", "Brave", "Safari"] as const;
type MacBrowser = typeof macBrowsers[number];
declare global {
  interface Window {
    chooseBrowserPages?: (browser: MacBrowser) => Promise<unknown> | null;
  }
}

function safariBookmarks(xml: string) {
  // plutil emitted this XML from the owner's selection. Only follow bookmark
  // lists and leaves. Ignore reading metadata, dates and embedded images.
  const document = new DOMParser().parseFromString(xml, "application/xml");
  const roots = emptyRoots();
  function field(dict: Element, key: string) {
    for (const child of dict.children) {
      if (child.localName === "key" && child.textContent === key) return child.nextElementSibling;
    }
    return null;
  }
  function visit(dict: Element, parent: Folder, depth: number) {
    if (depth > 64) throw new Error("Choose a bookmark tree up to 64 folders deep.");
    const entries = field(dict, "Children");
    if (!entries && depth) return; // Empty Safari folders can omit Children.
    if (!entries || entries.localName !== "array") throw new Error("Safari’s bookmark list is unreadable.");
    for (const child of entries.children) {
      const type = field(child, "WebBookmarkType")?.textContent;
      if (type === "WebBookmarkTypeLeaf") {
        const url = field(child, "URLString")?.textContent;
        if (!url || !webAddress(url)) continue;
        const info = field(child, "URIDictionary");
        parent.children.push({ type: "url", name: (info && field(info, "title")?.textContent) || url, url });
      } else if (type === "WebBookmarkTypeList") {
        const name = field(child, "Title")?.textContent ?? "";
        if (!depth && name === "com.apple.ReadingList") continue;
        if (!depth && name === "BookmarksBar") visit(child, roots.bookmark_bar, depth + 1);
        else if (!depth && name === "BookmarksMenu") visit(child, roots.other, depth + 1);
        else {
          const nested = folder(name);
          parent.children.push(nested);
          visit(child, nested, depth + 1);
        }
      }
    }
  }
  const top = document.querySelector("plist > dict");
  if (!top) throw new Error("Safari’s bookmark list is unreadable.");
  visit(top, roots.other, 0);
  return roots;
}

function bookmarkItems(roots: Roots) {
  const items: Extract<BrowserExport, { kind: "bookmarks" }>["items"] = [];
  const encoder = new TextEncoder();
  let bytes = 0;
  function visit(parent: Folder, root: keyof Roots, folders: string[]) {
    for (const node of parent.children) {
      if (node.type === "folder") visit(node, root, [...folders, node.name.slice(0, 1024)]);
      else {
        if (node.url.length > 16384) continue;
        const item = { title: node.name.slice(0, 8192), url: node.url, toolbar: root === "bookmark_bar", mobile: root === "synced", folders };
        bytes += encoder.encode(JSON.stringify(item)).byteLength + 1;
        if (bytes > exportLimit || items.length >= exportEntryLimit) throw new Error("These bookmarks are too large. Choose a smaller export.");
        items.push(item);
      }
    }
  }
  for (const key of Object.keys(roots) as Array<keyof Roots>) visit(roots[key], key, []);
  return items;
}

export async function chooseDesktopPages(browser: MacBrowser) {
  const selected = await window.chooseBrowserPages?.(browser);
  if (!selected) return null;
  const error = z.object({ error: z.string() }).safeParse(selected);
  if (error.success) throw new Error(error.data.error);
  const file = z.object({ kind: z.enum(["chromium", "plist"]), text: z.string() }).safeParse(selected);
  const data = file.success
    ? { kind: "bookmarks", items: bookmarkItems(file.data.kind === "plist" ? safariBookmarks(file.data.text) : parseChromiumBookmarks(file.data.text).roots) }
    : selected;
  const parsed = browserExport.safeParse(data);
  if (!parsed.success) throw new Error("No supported web pages were found. Try another file or use an export.");
  return parsed.data;
}
