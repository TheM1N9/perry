import { browserExport, exportLimit, webAddress, type BrowserExport } from "@/lib/browser-export";

/** Parse the selected export locally. Never render the HTML or send the raw file. */
export async function readBrowserExport(file: File): Promise<BrowserExport> {
  if (file.size > exportLimit) throw new Error("Choose an export smaller than 16 MB.");
  const text = await file.text();
  try {
    if (/\.json$/i.test(file.name)) {
      const { history } = JSON.parse(text);
      return browserExport.parse({ kind: "history", items: history.filter((item: { url: string }) => webAddress(item.url)) });
    }
    // Template contents stay inert, including images and scripts in untrusted exports.
    const template = document.createElement("template");
    template.innerHTML = text;
    const items = [];
    for (const link of template.content.querySelectorAll("dl a[href]")) {
      const url = link.getAttribute("href")!;
      if (!webAddress(url)) continue;
      const folders: string[] = [];
      for (let list = link.closest("dl"); list; list = list.parentElement?.closest("dl") ?? null) {
        const heading = list.previousElementSibling;
        if (heading?.matches("h3")) folders.unshift(heading.textContent ?? "");
        if (folders.length > 64) throw new Error();
      }
      items.push({ url, title: link.textContent ?? "", folders });
    }
    return browserExport.parse({ kind: "bookmarks", items });
  } catch {
    throw new Error("Choose a bookmarks HTML file or Safari history JSON with at least one web address.");
  }
}
