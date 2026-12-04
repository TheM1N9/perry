/**
 * Navigation and screens, end to end: a throwaway production Perry with 5,000 seeded chats, driven in headless
 * Chrome. No runner, no model.
 *
 *   pnpm build
 *   PERRY_E2E_BROWSER=/usr/bin/google-chrome bun artifacts/ux-nav/run.ts <outDir> [label] [--perf-only]
 *
 * Measures, the same way on any build (so a checkout of main gives the "before"):
 *  - sidebar: React fibers rendered per chat change (one off screen, one in view), main-thread time per change;
 *  - time to content on clicking a screen or a chat, cold vs after a 300 ms hover (prefetch on intent), and on
 *    going back to a screen 10 s later (stale-while-revalidate), at 150 ms of added round trip;
 *  - layout shift (CLS) per navigation.
 * Checks, unless --perf-only (the features are new):
 *  - the palette by keyboard alone: an action, a setting, Recent, ">" for actions, Alt+↓ to the next chat;
 *  - delete a chat, then Undo (button and ⌘Z), then delete for good; delete a project, then Undo;
 *  - every screen loaded (empty here), loading, failed and offline, photographed.
 * Writes <outDir>/<label>.json and screenshots; exit code 0 only when every check passed.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { perry, REPO, sleep } from "../engine-acp/harness";

const argv = process.argv.slice(2);
const perfOnly = argv.includes("--perf-only");
const [outArg, label = "run"] = argv.filter((arg) => !arg.startsWith("--"));
const out = resolve(outArg ?? "node_modules/.cache/ux-nav");
mkdirSync(out, { recursive: true });
process.env.PERRY_E2E_BROWSER ??= "/usr/bin/google-chrome";
const CHATS = Number(process.env.UX_NAV_CHATS ?? 5000);

const app = await perry({
  name: "ux-nav", outDir: out, engine: "codex",
  runnerEnv: (home) => ({ CODEX_HOME: join(home, "empty-codex"), CLAUDE_CONFIG_DIR: join(home, "empty-claude") }),
  env: {
    PERRY_EMBED_MODEL: "connector-fixture", PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts/connector-details/preload.mjs")).href}`,
  },
});
const { BASE, KEY, check, notes } = app;
const metrics: Record<string, unknown> = { label, chats: CHATS };
const shots: string[] = [];

type Chat = { id: string; title: string; pinned: boolean; lastMessageAt: number };

// What renders: a stand-in for React DevTools' hook, which production React also calls on every commit. A fiber
// counts as rendered in a commit when it is new, or its props or state object changed (a bailed-out fiber keeps
// both). Fibers under the sidebar's element are counted apart.
const HOOK = `(() => {
  const stats = { commits: 0, fns: 0, sidebarFns: 0, sidebarHost: 0 };
  const seen = new WeakSet();
  let renderers = new Map(), next = 0;
  window.__uxnav = stats;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers, isDisabled: false, checkDCE() {},
    inject(renderer) { renderers.set(++next, renderer); return next; },
    onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) {
      stats.commits++;
      const stack = [[root.current, false]];
      while (stack.length) {
        const [fiber, inSidebar] = stack.pop();
        const alt = fiber.alternate;
        const rendered = alt ? (fiber.memoizedProps !== alt.memoizedProps || fiber.memoizedState !== alt.memoizedState) : !seen.has(fiber);
        seen.add(fiber);
        const here = inSidebar || (fiber.tag === 5 && fiber.stateNode && fiber.stateNode.getAttribute && fiber.stateNode.getAttribute("data-sidebar") === "sidebar");
        if (rendered) {
          if ([0, 1, 11, 14, 15].includes(fiber.tag)) { stats.fns++; if (here) stats.sidebarFns++; }
          else if (fiber.tag === 5 && here) stats.sidebarHost++;
        }
        if (fiber.sibling) stack.push([fiber.sibling, inSidebar]);
        if (fiber.child) stack.push([fiber.child, here]);
      }
    },
  };
  window.__uxnavShift = 0;
  try { new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) {
    window.__uxnavShift += entry.value;
    // What moved, for the bigger shifts: the element and how far.
    if (entry.value > 0.01) (window.__uxnavMoved ??= []).push({ at: location.pathname, value: Number(entry.value.toFixed(4)), sources: (entry.sources ?? []).slice(0, 3).map((s) => ({
      node: s.node instanceof Element ? s.node.tagName.toLowerCase() + [...s.node.attributes].filter((a) => a.name.startsWith("data-") || a.name === "aria-label").map((a) => "[" + a.name + (a.value ? "=" + a.value.slice(0, 30) : "") + "]").join("") + "." + String(s.node.className).slice(0, 60) : String(s.node?.nodeName),
      from: [s.previousRect.y, s.previousRect.height].map(Math.round), to: [s.currentRect.y, s.currentRect.height].map(Math.round) })) });
  } }).observe({ type: "layout-shift", buffered: true }); } catch {}
})();`;

/** Screens, the query each opens with (to fail it on purpose), and how to tell it has its content. */
const SCREENS = [
  { href: "/board", query: "board:get" },
  { href: "/todos", query: "todos:board" },
  { href: "/live", query: "notes:listLive" },
  { href: "/meetings", query: "meetings:list" },
  { href: "/library", query: "library:list" },
  { href: "/brain", query: "notes:list" },
  { href: "/apps/connectors", query: null },
  { href: "/apps/skills", query: null },
] as const;
/** A chat's row in the sidebar (any build: by its link), or any chat row. */
const ROW = (id?: string) => id ? `[data-sidebar="sidebar"] a[href="/chat/${id}"]` : `[data-sidebar="sidebar"] a[href^="/chat/"]`;
const SETTINGS = ["general", "engines", "usage", "computers", "devices", "chats", "notifications", "desktop-pet", "telegram", "whatsapp", "people", "access", "logins", "security", "internet", "activity"];

let browser: Awaited<ReturnType<typeof app.openBrowser>> | undefined;
let connected: any;
let page: any;
let cdp: any;
let failed = false;

const shot = async (name: string) => {
  const file = `${label}-${name}.png`;
  await page.screenshot({ path: join(out, file) });
  shots.push(file);
};
/**
 * Milliseconds until the screen at `href` has content (the address, no skeleton or loading status, some text), or
 * -1 after 15 s. Timed from the last `clickLink`, or from now with `fromClick` false. A function with an argument,
 * never code built from strings.
 */
const contentAfter = (href: string, fromClick = true) => page.evaluate(({ path, fromClick }: { path: string; fromClick: boolean }) => new Promise<number>((done) => {
  const start: number = (fromClick && (window as any).__uxnavClick) || performance.now();
  const tick = () => {
    const main = document.querySelector<HTMLElement>('[data-slot="sidebar-inset"]') ?? document.querySelector<HTMLElement>("main");
    const ready = location.pathname === path && main && !main.querySelector('[data-slot="skeleton"], [role="status"][aria-label="Loading"], [aria-busy="true"]') && main.innerText.trim().length > 20;
    if (ready) return done(Math.round(performance.now() - start));
    if (performance.now() - start > 15000) return done(-1);
    requestAnimationFrame(tick);
  };
  tick();
}), { path: href, fromClick });
/** Milliseconds from the last `clickLink` until `text` is on the page, or -1 after 15 s. */
const textAfterClick = (text: string) => page.evaluate((said: string) => new Promise<number>((done) => {
  const start: number = (window as any).__uxnavClick;
  const tick = () => {
    if (document.body.innerText.includes(said)) return done(Math.round(performance.now() - start));
    if (performance.now() - start > 15000) return done(-1);
    requestAnimationFrame(tick);
  };
  tick();
}), text);
const clickLink = (selector: string) => page.evaluate((sel: string) => { (window as any).__uxnavClick = performance.now(); (document.querySelector(sel) as HTMLElement).click(); }, selector);
const settle = async (ms = 1500) => {
  // Quiet: no commit for 400 ms, at least `ms` after the call.
  const end = Date.now() + ms;
  let last = -1;
  for (let i = 0; i < 100; i++) {
    const commits = await page.evaluate(() => (window as any).__uxnav?.commits ?? 0);
    if (commits === last && Date.now() > end) return;
    last = commits;
    await sleep(400);
  }
};
/** One part of the run: a failure is recorded with a picture, and the parts after it still run. */
const stage = async (name: string, work: () => Promise<void>) => {
  try { await work(); } catch (error) {
    check(`stage:${name}`, false, String(error instanceof Error ? error.message : error).slice(0, 2000));
    try { await page.screenshot({ path: join(out, `${label}-failed-${name}.png`) }); } catch { /* the page is gone; the error says why */ }
    try { await latency(0); await page.unroute("**/api/backend/call"); } catch { /* nothing to undo */ }
  }
};
const latency = async (ms: number) => cdp.send("Network.emulateNetworkConditions", { offline: false, latency: ms, downloadThroughput: -1, uploadThroughput: -1 });

let completed = false;
try {
  // --- A Perry with 5,000 chats ----------------------------------------------------------------------------------
  const seeded = spawnSync("bun", [join(REPO, "artifacts/ux-nav/seed.ts"), app.home, String(CHATS)], { cwd: REPO, env: { ...process.env, PERRY_HOME: app.home }, encoding: "utf8" });
  if (seeded.status !== 0) throw new Error(`seed failed: ${seeded.stderr}`);
  const server = app.start("server");
  await app.until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok), "production server", 120);
  const chats = (await app.call<Chat[]>("dashboard:listChats", { key: KEY })).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastMessageAt - a.lastMessageAt);
  check("seeded", chats.length >= CHATS, { chats: chats.length });
  const unpinned = chats.filter((chat) => !chat.pinned);
  const listBytes = JSON.stringify(await app.call("dashboard:listChats", { key: KEY })).length;
  metrics.listChatsBytes = listBytes;

  browser = await app.openBrowser();
  const { chromium } = await import(pathToFileURL(process.env.PERRY_E2E_PLAYWRIGHT ?? join(homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs")).href);
  connected = await chromium.connectOverCDP(`http://127.0.0.1:${browser.port}`);
  page = connected.contexts()[0].pages().find((item: any) => item.url().startsWith(BASE));
  await page.addInitScript(HOOK);
  cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Network.enable");
  const listFetches = { count: 0 };
  page.on("request", (request: any) => { if (request.url().endsWith("/api/backend/call") && request.postData()?.includes('"dashboard:listChats"')) listFetches.count++; });

  const open = unpinned[0];
  await page.goto(`${BASE}/chat/${open.id}`);
  await page.locator(ROW()).first().waitFor({ timeout: 60_000 });
  await settle(3000);
  await shot("01-chat-5000");

  // --- Sidebar: what one chat changing costs -----------------------------------------------------------------------
  const change = async (target: Chat, title: string) => {
    const before = listFetches.count;
    const stats0 = await page.evaluate(() => ({ ...(window as any).__uxnav }));
    const m0 = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m: any) => [m.name, m.value]));
    const t0 = Date.now();
    await app.call("dashboard:renameChat", { key: KEY, id: target.id, title });
    await app.until(() => listFetches.count > before, "the list refetched", 20);
    await settle(600);
    const stats1 = await page.evaluate(() => ({ ...(window as any).__uxnav }));
    const m1 = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m: any) => [m.name, m.value]));
    return {
      commits: stats1.commits - stats0.commits, fns: stats1.fns - stats0.fns, sidebarFns: stats1.sidebarFns - stats0.sidebarFns, sidebarHost: stats1.sidebarHost - stats0.sidebarHost,
      scriptMs: Math.round((m1.ScriptDuration - m0.ScriptDuration) * 1000), taskMs: Math.round((m1.TaskDuration - m0.TaskDuration) * 1000), wallMs: Date.now() - t0,
    };
  };
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const summarize = (runs: Array<Record<string, number>>) => Object.fromEntries(Object.keys(runs[0]).map((key) => [key, median(runs.map((run) => run[key]))]));
  const offscreen = [];
  for (let i = 0; i < 7; i++) offscreen.push(await change(unpinned[3000], `Off-screen rename ${i}`));
  const visible = [];
  for (let i = 0; i < 7; i++) visible.push(await change(unpinned[5], `Visible rename ${i}`));
  metrics.sidebarPerChange = { offscreen: summarize(offscreen), visible: summarize(visible), runs: { offscreen, visible } };
  check("sidebarMeasured", offscreen.length === 7 && visible.length === 7, metrics.sidebarPerChange);
  const shown = await page.locator(ROW(unpinned[5].id)).innerText().catch(() => "");
  check("visibleRenameShown", shown.includes("Visible rename 6"), { shown });

  await stage("prefetch", async () => {
  // --- Prefetch on intent and stale-while-revalidate, at 150 ms of round trip --------------------------------------
  const timing: Record<string, Record<string, number>> = {};
  await latency(150);
  for (const screen of SCREENS.slice(0, 6)) {
    const link = `[data-sidebar="sidebar"] a[href="${screen.href}"]`;
    const row: Record<string, number> = {};
    if (!(await page.locator(link).count())) {
      // Brain is in the You menu, not the sidebar: cold only, by the address.
      timing[screen.href] = row;
      continue;
    }
    await page.goto(`${BASE}/chat/${open.id}`); await page.locator(ROW()).first().waitFor(); await settle(2000);
    await clickLink(link); row.cold = await contentAfter(screen.href);
    await page.goto(`${BASE}/chat/${open.id}`); await page.locator(ROW()).first().waitFor(); await settle(2000);
    await page.hover(link); await sleep(300);
    await clickLink(link); row.afterHover = await contentAfter(screen.href);
    // Back to a chat, then to the screen again 10 s later.
    await page.mouse.move(900, 400);
    await clickLink(ROW(unpinned[1].id)); await sleep(10_000);
    await clickLink(link); row.back10s = await contentAfter(screen.href);
    timing[screen.href] = row;
  }
  // A chat, cold and after hovering its row (the row prefetch was there before; measured for comparison).
  {
    const target = unpinned[10];
    const row: Record<string, number> = {};
    const said = `Answer 29 in chat ${Number(target.title.slice(-4))}`;
    await page.goto(`${BASE}/todos`); await page.locator(ROW()).first().waitFor(); await settle(2000);
    await clickLink(ROW(target.id)); row.cold = await textAfterClick(said);
    await page.goto(`${BASE}/todos`); await page.locator(ROW()).first().waitFor(); await settle(2000);
    await page.hover(ROW(target.id)); await sleep(300);
    await clickLink(ROW(target.id)); row.afterHover = await textAfterClick(said);
    timing.chat = row;
  }
  await latency(0);
  metrics.timeToContentMs = timing;
  check("prefetchMeasured", Object.values(timing).some((row) => row.cold > 0), timing);

  });
  await stage("cls", async () => {
  // --- Layout shift per navigation -----------------------------------------------------------------------------------
  {
    await page.goto(`${BASE}/chat/${open.id}`); await page.locator(ROW()).first().waitFor(); await settle(2000);
    const shifts: Record<string, number> = {};
    for (const href of ["/board", "/todos", "/live", "/meetings", "/library", `/chat/${unpinned[2].id}`, "/todos"]) {
      const before = await page.evaluate(() => (window as any).__uxnavShift);
      const selector = href.startsWith("/chat/") ? ROW(href.slice(6)) : `[data-sidebar="sidebar"] a[href="${href}"]`;
      // A real click, as a person makes it: CLS leaves out shifts within 500 ms of input, and a script's click() is no input.
      await page.locator(selector).click(); await page.mouse.move(900, 400); await sleep(2000);
      shifts[href.startsWith("/chat/") ? "/chat/:id" : href] = Number(((await page.evaluate(() => (window as any).__uxnavShift)) - before).toFixed(4));
    }
    metrics.clsPerNavigation = shifts;
    metrics.clsMoved = await page.evaluate(() => (window as any).__uxnavMoved ?? []);
    check("clsUnderPointOne", Object.values(shifts).every((value) => value < 0.1), shifts);
  }
  });

  if (!perfOnly) {
    await stage("palette", async () => {
    // --- The palette, keyboard only --------------------------------------------------------------------------------
    await page.goto(`${BASE}/chat/${open.id}`); await page.locator(ROW()).first().waitFor(); await settle(1500);
    const dialog = page.getByRole("dialog", { name: "Search Perry" });
    const palette = async (text: string) => {
      await page.keyboard.press("ControlOrMeta+k");
      await dialog.waitFor();
      if (text) await page.keyboard.type(text, { delay: 20 });
      await sleep(400);
    };
    await palette("");
    const recentFirst = await page.evaluate(() => document.querySelector('[cmdk-group-heading]')?.textContent ?? "");
    await shot("10-palette-recent");
    check("paletteOpensWithRecentFirst", recentFirst === "Recent", { firstGroup: recentFirst });
    check("paletteShowsKeyHints", await page.locator("[data-palette-keys]").isVisible());
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });

    await palette("rotate");
    await shot("11-palette-setting");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/settings\/security/);
    await page.locator('section[aria-label="Rotate key"][data-found]').waitFor({ timeout: 5_000 }).then(() => check("paletteSettingScrollsToBlock", true), () => check("paletteSettingScrollsToBlock", false));

    await palette("pair");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/settings\/devices/);
    const pairing = await page.locator("[data-device-pairing]").first().waitFor({ timeout: 10_000 }).then(() => page.locator("[data-device-pairing]").first().getAttribute("data-device-pairing"), () => null);
    const reachable = await page.locator("[data-device-pairing]").first().getAttribute("data-pairing-reachable").catch(() => null);
    const qrShown = await page.locator("[data-pairing-qr]").count();
    await shot("12-pairing-from-palette");
    // E3: this Perry listens on loopback only, so no address answers, and no QR shows.
    check("palettePairStartsCode", pairing === "open", { pairing });
    check("pairingNoQrBeforeAnAddressAnswers", reachable === "false" ? qrShown === 0 : qrShown === 1, { reachable, qrShown });

    await palette(">new proj");
    const onlyActions = await page.evaluate(() => [...document.querySelectorAll("[cmdk-group-heading]")].map((node) => node.textContent));
    await page.keyboard.press("Enter");
    await page.locator('input[aria-label="Project name"]').waitFor();
    await page.keyboard.type("Palette project");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/projects\//);
    check("paletteActionsOnlyAndNewProject", onlyActions.every((heading: string) => heading === "Actions"), { groups: onlyActions });
    const projectUrl = new URL(page.url()).pathname;

    await palette("");
    const recent = await page.locator("[data-recent]").evaluateAll((nodes: Element[]) => nodes.map((node) => node.getAttribute("data-recent")));
    check("paletteRecentHasWhereYouWent", recent.includes(projectUrl) && recent.includes("/settings/security"), { recent });
    await page.keyboard.press("Escape");

    await page.goto(`${BASE}/chat/${unpinned[0].id}`); await page.locator(ROW()).first().waitFor(); await settle(1000);
    await page.locator("body").click({ position: { x: 900, y: 300 } }).catch(() => {});
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForURL(new RegExp(`/chat/${unpinned[1].id}`), { timeout: 5_000 }).then(() => check("altDownOpensNextChat", true), () => check("altDownOpensNextChat", false, { url: page.url() }));

    });
    await stage("undo", async () => {
    // --- Undo over confirm ----------------------------------------------------------------------------------------
    await page.goto(`${BASE}/chat/${open.id}`); await page.locator(ROW()).first().waitFor(); await settle(1000);
    const victim = unpinned[12];
    const row = page.locator(ROW(victim.id));
    const deleteFromMenu = async (chat: Chat) => {
      await page.locator(ROW(chat.id)).hover();
      await page.getByRole("button", { name: `Options for ${chat.title}` }).click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
    };
    await deleteFromMenu(victim);
    const goneAt = Date.now();
    await row.waitFor({ state: "detached", timeout: 2_000 });
    const hiddenMs = Date.now() - goneAt;
    await page.getByRole("button", { name: "Undo" }).waitFor();
    await shot("20-deleted-with-undo");
    await page.getByRole("button", { name: "Undo" }).click();
    await row.waitFor({ timeout: 2_000 }).then(() => check("deleteThenUndoRestores", true, { hiddenMs }), () => check("deleteThenUndoRestores", false));
    await sleep(7_000);
    check("undoneChatStillOnServer", (await app.call<Chat[]>("dashboard:listChats", { key: KEY })).some((chat) => chat.id === victim.id));

    const second = unpinned[13];
    await deleteFromMenu(second);
    await page.locator(ROW(second.id)).waitFor({ state: "detached", timeout: 2_000 });
    await page.locator("body").click({ position: { x: 900, y: 300 } }).catch(() => {});
    await page.keyboard.press("Control+z");
    await page.locator(ROW(second.id)).waitFor({ timeout: 2_000 }).then(() => check("ctrlZUndoesDelete", true), () => check("ctrlZUndoesDelete", false));

    await deleteFromMenu(victim);
    await sleep(8_000);
    check("deletedForGoodAfterUndoRunsOut", !(await app.call<Chat[]>("dashboard:listChats", { key: KEY })).some((chat) => chat.id === victim.id));

    const folder = page.getByRole("button", { name: /^Palette project, a project/ });
    await folder.hover();
    await page.getByRole("button", { name: "Options for Palette project" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await folder.waitFor({ state: "detached", timeout: 2_000 });
    await page.getByRole("button", { name: "Undo" }).last().click();
    await folder.waitFor({ timeout: 2_000 }).then(() => check("deleteProjectThenUndoRestores", true), () => check("deleteProjectThenUndoRestores", false));

    });
    await stage("screens", async () => {
    // --- Every screen: loaded (empty in this Perry), loading, failed, offline -----------------------------------
    const states: Record<string, Record<string, boolean>> = {};
    for (const screen of SCREENS) {
      const name = screen.href.replace(/\W+/g, "-").replace(/^-/, "");
      const state: Record<string, boolean> = {};
      await page.goto(`${BASE}${screen.href}`);
      state.loaded = (await contentAfter(screen.href, false)) >= 0;
      await shot(`30-${name}-loaded`);
      // Loading: the screen's own skeleton, seen through 1.5 s of round trip.
      const link = `[data-sidebar="sidebar"] a[href="${screen.href}"]`;
      if (await page.locator(link).count()) {
        await page.goto(`${BASE}/chat/${open.id}`); await page.locator(ROW()).first().waitFor();
        await latency(1500);
        await clickLink(link);
      } else {
        await latency(1500);
        await page.goto(`${BASE}${screen.href}`, { waitUntil: "commit" });
        await page.locator("[data-sidebar=\"sidebar\"]").waitFor({ timeout: 30_000 }).catch(() => {});
        await sleep(300);
      }
      // On the screen's address while its data is still on the way: its own skeleton or loading status, not the old page's.
      await page.waitForFunction((href: string) => location.pathname === href, screen.href, { timeout: 15_000 }).catch(() => {});
      state.loadingShowsSkeleton = await page.evaluate((href: string) => location.pathname === href && Boolean(document.querySelector('[data-slot="sidebar-inset"] :is([data-slot="skeleton"], [role="status"][aria-label="Loading"], [aria-busy="true"])')), screen.href);
      await shot(`31-${name}-loading`);
      await latency(0);
      if (screen.query) {
        await page.route("**/api/backend/call", (route: any) => route.request().postDataJSON()?.path === screen.query
          ? route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "Synthetic failure from the ux-nav check." }) })
          : route.fallback());
        await page.goto(`${BASE}${screen.href}`);
        state.failedShowsRecovery = await page.getByRole("button", { name: "Try again" }).waitFor({ timeout: 10_000 }).then(() => true, () => false);
        await shot(`32-${name}-failed`);
        await page.unroute("**/api/backend/call");
      }
      states[screen.href] = state;
    }
    for (const slug of SETTINGS) {
      await page.goto(`${BASE}/settings/${slug}`);
      await page.waitForLoadState("networkidle").catch(() => {});
      await sleep(800);
      await shot(`40-settings-${slug}`);
    }
    // Settings search, keyboard only.
    await page.goto(`${BASE}/settings/general`);
    await page.locator("[data-settings-search]").focus();
    await page.keyboard.type("quiet");
    await sleep(200);
    await shot("41-settings-search");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/settings\/notifications/, { timeout: 5_000 }).then(() => check("settingsSearchFindsByWords", true), () => check("settingsSearchFindsByWords", false, { url: page.url() }));
    metrics.screenStates = states;
    check("everyScreenLoads", Object.entries(states).filter(([key]) => key !== "offline").every(([, state]) => state.loaded), states);
    check("everyScreenFailsWithRecovery", Object.values(states).every((state) => state.failedShowsRecovery !== false), states);
    });

    await stage("offline", async () => {
    // Offline, last since it stops Perry: the server goes away while a screen is open. What it had stays on screen,
    // the banner says so, and a link clicked meanwhile keeps the page instead of the browser's offline page.
    await page.goto(`${BASE}/todos`); await contentAfter("/todos", false);
    server.kill("SIGTERM");
    const said = await page.locator("[data-offline-notice]").waitFor({ timeout: 20_000 }).then(() => true, () => false);
    await page.locator(`[data-sidebar="sidebar"] a[href="/board"]`).click();
    await sleep(2_000);
    await shot("33-offline");
    const kept = { notice: said, url: new URL(page.url()).pathname, sidebar: await page.locator(ROW()).first().isVisible().catch(() => false) };
    check("offlineKeepsWhatItHad", kept.notice && kept.url === "/todos" && kept.sidebar, kept);
    });
  }
  completed = true;
} catch (error) {
  failed = true;
  console.error(error);
  notes.error = String(error instanceof Error ? error.stack : error);
  try { await page?.screenshot({ path: join(out, `${label}-failure.png`) }); } catch { /* no page to photograph */ }
} finally {
  writeFileSync(join(out, `${label}.json`), JSON.stringify({ metrics, checks: app.checks, notes, shots, browserErrors: browser?.errors ?? [] }, null, 2));
  try { await connected?.close(); } catch { /* already closed */ }
  browser?.close();
  await app.finish({ metrics });
}
const ok = completed && !failed && Object.values(app.checks).every(Boolean);
console.log(JSON.stringify(metrics, null, 2));
console.log(ok ? "PASS" : "FAIL");
process.exit(ok ? 0 : 1);
