import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { webAddress, type BrowserExport } from "../lib/browser-export";

type Folder = { type: "folder"; name: string; children: Bookmark[] };
type Bookmark = Folder | { type: "url"; name: string; url: string };
const folder = (name: string): Folder => ({ type: "folder", name, children: [] });
function emptyRoots() {
  return { bookmark_bar: folder("Bookmarks bar"), other: folder("Other bookmarks"), synced: folder("Mobile bookmarks") };
}
type Roots = ReturnType<typeof emptyRoots>;

/** Copy only display names, web addresses and the folder hierarchy, never sync metadata. */
export function chromiumBookmarks(file: string) {
  try {
    const input = JSON.parse(readFileSync(file, "utf8"));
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
  } catch { throw new Error("The import couldn't read the bookmarks. Export them as HTML and choose that file."); }
}

export function exportedBookmarks(data: Extract<BrowserExport, { kind: "bookmarks" }>) {
  const roots = emptyRoots();
  const folders = new Map<Folder, Map<string, Folder>>();
  for (const item of data.items) {
    let parent = item.toolbar ? roots.bookmark_bar : roots.other;
    for (const name of item.folders) {
      const children = folders.get(parent) ?? new Map<string, Folder>();
      folders.set(parent, children);
      let child = children.get(name);
      if (!child) {
        child = folder(name);
        children.set(name, child);
        parent.children.push(child);
      }
      parent = child;
    }
    parent.children.push({ type: "url", name: item.title, url: item.url });
  }
  return { roots, count: data.items.length };
}

export function writeBookmarks(file: string, { roots, count }: { roots: Roots; count: number }) {
  if (!count) throw new Error("The import found no web bookmarks. Your bookmarks are unchanged.");
  let id = 0;
  const now = String(BigInt(Date.now()) * 1000n + 11644473600000000n);
  function identify(node: Bookmark) {
    Object.assign(node, { id: String(++id), guid: randomUUID(), date_added: now, date_modified: now });
    if (node.type === "folder") node.children.forEach(identify);
  }
  Object.values(roots).forEach(identify);
  writeFileSync(file, JSON.stringify({ version: 1, roots }), { mode: 0o600 });
  return count;
}

/** Use a staged snapshot of Perry's own Chromium schema. Don't leave old visit IDs
 * in auxiliary tables pointing at unrelated pages after replacement. */
export function replaceHistory(file: string, data: Extract<BrowserExport, { kind: "history" }>) {
  const history = new DatabaseSync(file);
  try {
    history.exec("PRAGMA trusted_schema=OFF; BEGIN");
    for (const { name } of history.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()) {
      if (typeof name !== "string" || !/^\w+$/.test(name)) throw new Error();
      if (name === "meta" || name.startsWith("sqlite_") || name.startsWith("downloads")) continue;
      history.exec(`DELETE FROM "${name}"`);
    }
    const add = history.prepare("INSERT INTO urls(url,title,visit_count,typed_count,last_visit_time,hidden) VALUES(?,?,1,0,?,0)");
    const update = history.prepare("UPDATE urls SET visit_count=visit_count+1, title=COALESCE(NULLIF(?, ''), title), last_visit_time=? WHERE id=?");
    const visit = history.prepare("INSERT INTO visits(url,visit_time,transition) VALUES(?,?,805306368)");
    const pages = new Map<string, number | bigint>();
    for (const item of [...data.items].sort((a, b) => a.time_usec - b.time_usec)) {
      const time = BigInt(item.time_usec) + 11644473600000000n;
      const url = new URL(item.url).href;
      let id = pages.get(url);
      if (id === undefined) {
        id = add.run(url, item.title, time).lastInsertRowid;
        pages.set(url, id);
      } else update.run(item.title, time, id);
      visit.run(id, time);
    }
    history.exec("COMMIT");
    return pages.size;
  } catch { throw new Error("The import couldn't convert this history for Perry’s browser."); }
  finally { history.close(); }
}
