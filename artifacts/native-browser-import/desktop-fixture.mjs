/** Launched only inside the disposable headless Electron runtime by pages.ts.
 * Real desktop reader, simulated native selection and source process state. */
import { app } from "electron";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chooseBrowserPages } from "../../pet/desktop/browser-pages.js";

app.dock?.hide();
app.whenReady().then(async () => {
  const home = process.env.PERRY_PAGES_FIXTURE;
  assert(home && home === process.env.HOME && home === process.env.PERRY_HOME && home.includes("/perry-pages-"));
  const chrome = join(home, "Library", "Application Support", "Google", "Chrome");
  const brave = join(home, "Library", "Application Support", "BraveSoftware", "Brave-Browser");
  const safari = join(home, "Library", "Safari");
  const profile = join(chrome, "Profile 2"), other = join(brave, "Default");
  for (const dir of [profile, other, safari]) mkdirSync(dir, { recursive: true });
  const select = (browser, file, running = false) => chooseBrowserPages(browser, async options => {
    assert(options.properties.includes("noResolveAliases") && options.defaultPath.startsWith(home));
    return { canceled: !file, filePaths: file ? [file] : [] };
  }, { home, isRunning: async () => running });
  const links = join(profile, "Bookmarks");
  writeFileSync(links, JSON.stringify({ version: 1, roots: { bookmark_bar: { type: "folder", children: [
    { type: "url", name: "Chrome test", url: "https://chrome.invalid/" },
    { type: "url", name: "Local test", url: "file:///example" },
  ] } } }));
  const original = readFileSync(links);
  assert.equal(await select("Google Chrome", null), null);
  assert.match((await select("Google Chrome", links, true)).error, /Quit Google Chrome/);
  assert.match((await select("Brave", links)).error, /Links/);
  assert.match((await select("Google Chrome", join(profile, "Preferences"))).error, /Links/);
  symlinkSync(links, join(other, "Bookmarks"));
  assert.match((await select("Brave", join(other, "Bookmarks"))).error, /Links/);
  symlinkSync(profile, join(brave, "Profile 1"));
  assert.match((await select("Brave", join(brave, "Profile 1", "Bookmarks"))).error, /Links/);
  const chromium = await select("Google Chrome", links);
  assert.equal(chromium.kind, "chromium");
  assert.deepEqual(readFileSync(links), original);

  const time = Date.now() * 1000 - 60000000;
  const history = join(other, "History"), safariHistory = join(safari, "History.db");
  for (const path of [history, safariHistory]) {
    const db = new DatabaseSync(path);
    try {
      if (path === history) {
        db.exec("CREATE TABLE urls(id INTEGER PRIMARY KEY,url TEXT,title TEXT,hidden INTEGER); CREATE TABLE visits(url INTEGER, visit_time INTEGER); INSERT INTO urls VALUES(1,'https://brave.invalid/','Brave test',0)");
        db.prepare("INSERT INTO urls VALUES(2,?,'Too long',0)").run("https://brave.invalid/" + "x".repeat(16400));
        db.prepare("INSERT INTO visits VALUES(2,?)").run(BigInt(time) + 11644473600000000n);
        db.prepare("INSERT INTO visits VALUES(1,?)").run(BigInt(time) + 11644473600000000n);
      } else {
        db.exec("CREATE TABLE history_items(id INTEGER PRIMARY KEY,url TEXT); CREATE TABLE history_visits(history_item INTEGER,title TEXT,visit_time REAL); INSERT INTO history_items VALUES(1,'https://safari.invalid/')");
        db.prepare("INSERT INTO history_visits VALUES(1,'Safari test',?)").run(time / 1e6 - 978307200);
      }
    } finally { db.close(); }
  }
  const plist = join(safari, "Bookmarks.plist");
  execFileSync("/usr/bin/plutil", ["-convert", "binary1", "-o", plist, "-"], { input: JSON.stringify({
    Children: [
      { WebBookmarkType: "WebBookmarkTypeList", Title: "BookmarksMenu" },
      { WebBookmarkType: "WebBookmarkTypeList", Title: "com.apple.ReadingList", Children: [
        { WebBookmarkType: "WebBookmarkTypeLeaf", URLString: "https://reading.invalid/" },
      ] },
      { WebBookmarkType: "WebBookmarkTypeList", Title: "BookmarksBar", Children: [
      { WebBookmarkType: "WebBookmarkTypeLeaf", URLString: "https://apple.invalid/", URIDictionary: { title: "Pears & apples" } },
    ] }],
  }) });
  const before = [history, safariHistory, plist].map(path => readFileSync(path));
  const files = [other, safari].map(path => readdirSync(path));
  const braveVisits = await select("Brave", history), safariVisits = await select("Safari", safariHistory);
  const apple = await select("Safari", plist);
  assert.equal(apple.kind, "plist");
  for (const visits of [braveVisits, safariVisits]) {
    assert.equal(visits.kind, "history", visits.error);
    assert.equal(visits.items.length, 1);
    assert.equal(visits.items[0].time_usec, time);
  }
  assert.deepEqual([history, safariHistory, plist].map(path => readFileSync(path)), before);
  assert.deepEqual([other, safari].map(path => readdirSync(path)), files);
  writeFileSync(history + "-wal", "pending");
  assert.match((await select("Brave", history)).error, /pending/);
  writeFileSync(join(home, "selections.json"), JSON.stringify({ chromium, braveVisits, apple, safariVisits, electron: process.versions.electron }), { mode: 0o600 });
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
