/** Owner-selected bookmarks and history only. The renderer never supplies a path.
 * No background launches, arbitrary file reads, destination paths or manifests. */
import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const maxBytes = 16 * 1024 * 1024;
const maxVisits = 100_000;

function location(browser, home) {
  const library = join(home, "Library");
  switch (browser) {
    case "Google Chrome": return { root: join(library, "Application Support", "Google", "Chrome"), executable: "Google Chrome" };
    case "Brave": return { root: join(library, "Application Support", "BraveSoftware", "Brave-Browser"), executable: "Brave Browser" };
    case "Safari": return { root: join(library, "Safari"), executable: "Safari" };
    default: return null;
  }
}

async function running(executable) {
  // The owned destination may itself use the installed Chrome binary.
  const own = join(process.env.PERRY_HOME ?? join(homedir(), ".perry"), "browser");
  const main = `.app/Contents/MacOS/${executable}`;
  const { stdout } = await exec("/bin/ps", ["-axww", "-o", "command="], { timeout: 5000, maxBuffer: 64 * 1024 * 1024 });
  return stdout.split("\n").some(line => {
    const command = line.trim();
    return (command.endsWith(main) || command.includes(main + " ")) && !command.includes(`--user-data-dir=${own}/`);
  });
}

async function history(file, safari) {
  // Immutable mode never creates a journal or shared-memory file. Avoid silently
  // dropping recent visits if the main file is not yet checkpointed.
  for (const suffix of ["-wal", "-journal"]) {
    const info = await lstat(file + suffix).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (info?.size) return { error: "History still has pending changes. Reopen the browser and quit normally, or use an export." };
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(`${pathToFileURL(file).href}?mode=ro&immutable=1`, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;");
    const query = safari
      ? "SELECT i.url, COALESCE(v.title,'') AS title, CAST(ROUND((v.visit_time + 978307200) * 1000000) AS INTEGER) AS time_usec FROM history_visits v JOIN history_items i ON i.id=v.history_item"
      : "SELECT u.url, COALESCE(u.title,'') AS title, v.visit_time - 11644473600000000 AS time_usec FROM visits v JOIN urls u ON u.id=v.url WHERE u.hidden=0";
    const items = [];
    let bytes = 0, scanned = 0;
    for (const row of db.prepare(query + " LIMIT ?").iterate(maxVisits + 1)) {
      if (++scanned > maxVisits) return { error: "This history exceeds 100,000 visits. Choose a smaller export." };
      if (typeof row.url !== "string" || row.url.length > 16384 || !Number.isSafeInteger(row.time_usec) || row.time_usec <= 0) continue;
      const url = URL.parse(row.url);
      if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) continue;
      row.title = typeof row.title === "string" ? row.title.slice(0, 8192) : "";
      bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
      if (bytes > maxBytes) return { error: "This history is too large. Choose a smaller export." };
      items.push(row);
    }
    return { kind: "history", items };
  } finally { db.close(); }
}

/** Only the native panel can choose the file. Test callers substitute a disposable
 * home and a panel response. Neither option is forwarded from IPC. */
export async function chooseBrowserPages(browser, showPanel, { home = homedir(), isRunning = running } = {}) {
  const source = location(browser, home);
  if (!source) return { error: "Choose Chrome, Brave or Safari." };
  const safari = browser === "Safari";
  const bookmarks = safari ? "Bookmarks.plist" : "Bookmarks";
  const visits = safari ? "History.db" : "History";
  const quit = { error: `Quit ${browser} completely, then choose the file again.` };
  const invalid = { error: `Choose ${bookmarks} or ${visits} in a ${browser} profile. Links aren’t supported.` };
  try {
    if (await isRunning(source.executable)) return quit;
    const { canceled, filePaths } = await showPanel({
      message: `Choose ${bookmarks} or ${visits} from ${browser} to preview in Perry.`,
      defaultPath: safari ? source.root : join(source.root, "Default"),
      properties: ["openFile", "noResolveAliases", "showHiddenFiles"],
      buttonLabel: "Preview in Perry",
    });
    if (canceled) return null;
    if (filePaths.length !== 1) return invalid;
    const file = filePaths[0], name = basename(file);
    const profile = relative(source.root, dirname(file));
    if ((safari ? profile !== "" : !/^(Default|Profile \d+)$/.test(profile)) || (name !== bookmarks && name !== visits)) return invalid;
    if (await realpath(file) !== file) return invalid;
    const before = await lstat(file);
    if (!before.isFile() || before.nlink !== 1) return invalid;
    if (await isRunning(source.executable)) return quit;
    let result;
    if (name === visits) {
      result = await history(file, safari);
    } else {
      if (before.size > maxBytes) return { error: "These bookmarks are too large. Choose a smaller export." };
      // XML retains dates and data fields that plutil cannot convert to JSON.
      result = safari
        ? { kind: "plist", text: (await exec("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", file], { timeout: 10000, maxBuffer: maxBytes })).stdout }
        : { kind: "chromium", text: await readFile(file, "utf8") };
    }
    const after = await lstat(file);
    if (after.nlink !== 1 || await realpath(file) !== file || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs || await isRunning(source.executable)) return quit;
    return result;
  } catch (error) {
    if (error.code === "EPERM" || error.code === "EACCES") return { error: "Allow Full Disk Access for Perry.app in System Settings → Privacy & Security, then quit and reopen Perry." };
    return { error: "Perry couldn’t read this file. Check the profile or choose an export." };
  }
}
