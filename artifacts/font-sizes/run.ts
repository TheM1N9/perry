// Default font sizes against T3 Code's, measured in the real dashboard. Failure inventory: README.md. Run `pnpm build` first.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { perry, sleep } from "../engine-acp/harness";

/**
 * A fresh production Perry on a spare port (no runner, no engine), a few chats,
 * messages and a Board task written through the backend, and the dashboard in
 * headless Chrome. Each probe finds one element and reads its computed font
 * size; each must be at least the size of T3 Code's equivalent element (its
 * Tailwind class, read from T3 Code's source and built CSS; the targets are in
 * README.md). It also checks that chat rows in the sidebar keep their height,
 * that no page scrolls sideways, and photographs Chat, Board and Settings in
 * light and dark at the default and a phone width. With `--before <result.json>`
 * (an earlier run, say on main) it prints both runs side by side.
 */
const args = process.argv.slice(2);
const beforeAt = args.indexOf("--before");
const beforeFile = beforeAt >= 0 ? args.splice(beforeAt, 2)[1] : undefined;
const output = resolve(args[0] ?? "node_modules/.cache/font-sizes");

type Viewport = "desktop" | "narrow";
const VIEWPORTS: Record<Viewport, { width: number; height: number; mobile: boolean }> = {
  desktop: { width: 1280, height: 800, mobile: false },
  narrow: { width: 390, height: 844, mobile: true },
};

/** Where an element is: a CSS selector, optionally narrowed to the deepest element under it whose own text starts with `text`. */
type Find = { css?: string; text?: string };
type Step = { click: Find } | { hover: Find } | { key: "Escape" };
type Probe = { name: string; page: string; find: Find; t3: number; t3Class: string; steps?: Step[]; viewports?: Viewport[] };
type Measured = { name: string; viewport: Viewport; px: number | null; lineHeight: string | null; t3: number; t3Class: string; ok: boolean };

const PROBE_CHAT = "Font size probe chat";
const UNREAD_CHAT = "Unread reply chat";
const SIDEBAR = "[data-slot=sidebar-container], [data-slot=sidebar-inner]";

const probes = (chat: string): Probe[] => [
  // The sidebar (offcanvas at phone width, so desktop only).
  { name: "Sidebar chat row", page: `/chat/${chat}`, find: { css: SIDEBAR, text: UNREAD_CHAT }, t3: 14, t3Class: "text-sm", viewports: ["desktop"] },
  { name: "Sidebar status label", page: `/chat/${chat}`, find: { css: `[data-slot=sidebar-inner] [data-status]` }, t3: 12, t3Class: "text-xs", viewports: ["desktop"] },
  { name: "Sidebar section label", page: `/chat/${chat}`, find: { css: SIDEBAR, text: "Chats" }, t3: 12, t3Class: "text-xs", viewports: ["desktop"] },
  { name: "Sidebar nav item", page: `/chat/${chat}`, find: { css: SIDEBAR, text: "Board" }, t3: 14, t3Class: "text-sm", viewports: ["desktop"] },
  // The chat.
  { name: "Chat header title", page: `/chat/${chat}`, find: { css: "h1", text: PROBE_CHAT }, t3: 14, t3Class: "text-sm" },
  { name: "User message", page: `/chat/${chat}`, find: { css: "main", text: "Can you show me a code sample?" }, t3: 14, t3Class: "text-sm (chat-markdown)" },
  { name: "Assistant message", page: `/chat/${chat}`, find: { css: "main", text: "Sure. Here is one:" }, t3: 14, t3Class: "text-sm (chat-markdown)" },
  { name: "Code block", page: `/chat/${chat}`, find: { css: "main pre", text: "const" }, t3: 13, t3Class: "--font-size-code 13px" },
  { name: "Inline code", page: `/chat/${chat}`, find: { css: "main :not(pre) > code", text: "inline" }, t3: 11.9, t3Class: "0.85em of 14px" },
  { name: "Message timestamp", page: `/chat/${chat}`, find: { css: "main time" }, t3: 12, t3Class: "text-xs" },
  { name: "Composer", page: `/chat/${chat}`, find: { css: ".prose-prompt" }, t3: 14, t3Class: "--font-size-prompt 14px", viewports: ["desktop"] },
  { name: "Composer (touch)", page: `/chat/${chat}`, find: { css: ".prose-prompt" }, t3: 16, t3Class: "--font-size-prompt-touch 16px", viewports: ["narrow"] },
  { name: "Composer hint", page: `/chat/${chat}`, find: { css: "main", text: "Type" }, t3: 12, t3Class: "text-xs" },
  // Settings.
  { name: "Settings nav item", page: "/settings/general", find: { css: "main a", text: "Engines" }, t3: 14, t3Class: "text-sm", viewports: ["desktop"] },
  { name: "Settings section title", page: "/settings/desktop-pet", find: { css: "main section h2", text: "Assistant" }, t3: 16, t3Class: "text-base" },
  { name: "Settings row label", page: "/settings/desktop-pet", find: { css: "main label", text: "Name" }, t3: 14, t3Class: "text-sm" },
  { name: "Settings description", page: "/settings/general", find: { css: "main", text: "To update, choose Update Perry" }, t3: 12, t3Class: "text-xs" },
  { name: "Small button", page: "/settings/general", find: { css: "main button", text: "Check" }, t3: 14, t3Class: "Button sm (text-sm)" },
  // Board.
  { name: "Board card title", page: "/board", find: { css: "main h3", text: "Sort the receipts" }, t3: 14, t3Class: "text-sm" },
  { name: "Board card body", page: "/board", find: { css: "main h3 + p" }, t3: 13, t3Class: "the Board's own 13px" },
  { name: "Board card meta", page: "/board", find: { css: "main h3 ~ div [data-age]" }, t3: 12, t3Class: "text-xs" },
  { name: "Board header button", page: "/board", find: { css: "main button", text: "New task" }, t3: 12, t3Class: "Button compact (text-xs)", viewports: ["desktop"] },
  { name: "Board list row meta", page: "/board?layout=list", find: { css: "main [data-line], main [data-age]" }, t3: 12, t3Class: "text-xs", viewports: ["desktop"] },
  // Popups.
  { name: "Menu item", page: `/chat/${chat}`, steps: [{ click: { css: "[aria-label='Account options']" } }], find: { css: "[data-slot=dropdown-menu-item]" }, t3: 14, t3Class: "text-sm (sm:)", viewports: ["desktop"] },
  { name: "Tooltip", page: `/chat/${chat}`, steps: [{ hover: { css: SIDEBAR, text: UNREAD_CHAT } }], find: { css: "[data-slot=tooltip-content]" }, t3: 12, t3Class: "text-xs", viewports: ["desktop"] },
  { name: "Toast", page: "/settings/notifications", steps: [{ click: { css: "[aria-label='Quiet hours']" } }], find: { css: "[data-sonner-toast] [data-title]" }, t3: 14, t3Class: "text-sm" },
];

// The page side: find an element, read its size, click or hover it.
const FIND = `(find) => {
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const roots = find.css ? [...document.querySelectorAll(find.css)] : [document.body];
  if (!find.text) return roots.find(visible) ?? null;
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.textContent.trim().startsWith(find.text) && node.parentElement && visible(node.parentElement)) return node.parentElement;
    }
  }
  return null;
}`;

const app = await perry({ name: "font-sizes", outDir: output, engine: null, runnerEnv: () => ({}),
  env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "" } });
const { BASE, KEY, check, notes, call, until, sql } = app;
app.start("server");
let passed = false;
try {
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok), "production server");
  await call("dashboard:skipOnboarding", { key: KEY });
  // An unread chat, so the sidebar shows a status label and its tooltip.
  const unread = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: unread, title: UNREAD_CHAT });
  const unreadThread = (await call<{ threadId: string }>("conversations:getById", { id: unread })).threadId;
  await call("agentStore:saveMessages", { threadId: unreadThread, messages: [{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi." }] });
  sql(`UPDATE "doc_conversations" SET doc = json_set(doc, '$.lastMessageAt', ?, '$.seenAt', ?) WHERE _id = ?`, [Date.now(), Date.now() - 60_000, unread]);
  // The chat the probes read: a question, and an answer with a code block and inline code.
  const chat = await call<string>("dashboard:createChat", { key: KEY });
  await call("dashboard:renameChat", { key: KEY, id: chat, title: PROBE_CHAT });
  const thread = (await call<{ threadId: string }>("conversations:getById", { id: chat })).threadId;
  await call("agentStore:saveMessages", { threadId: thread, messages: [
    { role: "user", content: "Can you show me a code sample?" },
    { role: "assistant", content: "Sure. Here is one:\n\n```ts\nconst total = items.reduce((sum, item) => sum + item.price, 0);\n```\n\nAnd `inline` code too." },
  ] });
  // A Board card.
  await call("tasks:queueFromDashboard", { key: KEY, title: "Sort the receipts", prompt: "Go through the receipts folder and file each one by month." });

  const browser = await app.openBrowser();
  const evaluate = browser.evaluate as (expression: string) => Promise<any>;
  const send = browser.send as (method: string, params?: object) => Promise<any>;
  const centre = async (find: Find): Promise<{ x: number; y: number }> => {
    const point = await evaluate(`(() => { const el = (${FIND})(${JSON.stringify(find)}); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!point) throw new Error(`not found: ${JSON.stringify(find)}`);
    return point;
  };
  const step = async (action: Step) => {
    if ("key" in action) {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      return;
    }
    const { x, y } = await centre("click" in action ? action.click : action.hover);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    if ("click" in action) {
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    }
  };
  const viewport = async (name: Viewport, scheme: "light" | "dark" = "light") => {
    const { width, height, mobile } = VIEWPORTS[name];
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    await send("Emulation.setTouchEmulationEnabled", { enabled: mobile });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
  };
  let at = "";
  const open = async (page: string) => {
    if (at === page) return;
    await send("Page.navigate", { url: `${BASE}${page}` });
    await until(() => evaluate(`document.readyState === "complete" && !document.body.innerText.includes("Loading")`), `${page} loaded`, 30);
    await sleep(1500);
    at = page;
  };
  const measure = async (find: Find, wait = 8): Promise<{ px: number; lineHeight: string } | null> => {
    for (let i = 0; i < wait * 4; i++) {
      const found = await evaluate(`(() => { const el = (${FIND})(${JSON.stringify(find)}); if (!el) return null; const cs = getComputedStyle(el); return { px: parseFloat(cs.fontSize), lineHeight: cs.lineHeight }; })()`);
      if (found) return found;
      await sleep(250);
    }
    return null;
  };

  const results: Measured[] = [];
  type Overflow = { pageScrollsSideways: boolean; clippedButtons: string[] };
  const overflow: Record<string, Overflow> = {};
  const rowHeights: Record<string, number[]> = {};
  for (const name of Object.keys(VIEWPORTS) as Viewport[]) {
    await viewport(name);
    at = "";
    for (const probe of probes(chat)) {
      if (probe.viewports && !probe.viewports.includes(name)) continue;
      // Steps open popups: start from a fresh page so nothing is left open.
      if (probe.steps) at = "";
      await open(probe.page);
      let found: { px: number; lineHeight: string } | null = null;
      try {
        for (const action of probe.steps ?? []) { await step(action); await sleep(probe.steps ? 900 : 0); }
        found = await measure(probe.find);
      } catch (error) {
        console.log(`  ${probe.name} (${name}): ${String(error)}`);
      }
      if (probe.steps) await step({ key: "Escape" });
      results.push({ name: probe.name, viewport: name, px: found?.px ?? null, lineHeight: found?.lineHeight ?? null, t3: probe.t3, t3Class: probe.t3Class,
        ok: found !== null && found.px + 0.05 >= probe.t3 });
    }
    // Nothing scrolls sideways, and no button cuts off its own words.
    for (const page of [`/chat/${chat}`, "/board", "/settings/general"]) {
      at = "";
      await open(page);
      overflow[`${name} ${page}`] = await evaluate(`(() => ({
        pageScrollsSideways: document.documentElement.scrollWidth > innerWidth + 1,
        clippedButtons: [...document.querySelectorAll("main button, main a, header button")]
          .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && el.scrollWidth > el.clientWidth + 1 && !el.querySelector(".truncate") && !el.classList.contains("truncate"); })
          .map((el) => el.innerText.trim().slice(0, 40)).filter(Boolean),
      }))()`);
      // At a phone's width the composer's controls still share one row.
      if (page.startsWith("/chat")) {
        rowHeights[`composerTops ${name}`] = await evaluate(`["Reply options", "Access"].map((label) => Math.round(document.querySelector(\`[aria-label^="\${label}"]\`)?.getBoundingClientRect().top ?? -1))`);
      }
      if (name === "desktop" && page.startsWith("/chat")) {
        rowHeights.chatRows = await evaluate(`[...document.querySelectorAll("[data-slot=sidebar-inner] a[href^='/chat/']")].map((el) => Math.round(el.getBoundingClientRect().height))`);
      }
    }
    // Photographs: each page in light and dark.
    for (const scheme of ["light", "dark"] as const) {
      await viewport(name, scheme);
      for (const [label, page] of [["chat", `/chat/${chat}`], ["board", "/board"], ["settings", "/settings/general"]] as const) {
        at = "";
        await open(page);
        const image = await send("Page.captureScreenshot", { format: "png" }) as { data: string };
        writeFileSync(join(output, `${label}-${scheme}-${name}.png`), Buffer.from(image.data, "base64"));
      }
    }
  }

  // The table: this run, and an earlier one beside it.
  const before: Measured[] = beforeFile && existsSync(beforeFile) ? (JSON.parse(readFileSync(beforeFile, "utf8")).notes?.measured ?? []) : [];
  const px = (value: number | null | undefined) => value == null ? "—" : `${Math.round(value * 10) / 10}px`;
  const rows = results.map((row) => {
    const earlier = before.find((item) => item.name === row.name && item.viewport === row.viewport);
    return `| ${row.name} | ${row.viewport} | ${beforeFile ? `${px(earlier?.px)} | ` : ""}${px(row.px)} | ${px(row.t3)} (${row.t3Class}) | ${row.ok ? "ok" : "BELOW"} |`;
  });
  const table = [`| Element | Width | ${beforeFile ? "Before | After" : "Perry"} | T3 Code | |`, `| --- | --- | ${beforeFile ? "--- | --- " : "--- "}| --- | --- |`, ...rows].join("\n");
  console.log(`\n${table}\n`);
  writeFileSync(join(output, "table.md"), `${table}\n`);
  notes.measured = results;
  notes.overflow = overflow;
  notes.rowHeights = rowHeights;

  for (const row of results) check(`${row.name} (${row.viewport}) at least ${row.t3}px`, row.ok, { px: row.px, lineHeight: row.lineHeight });
  check("chat rows in the sidebar keep their 32px height", (rowHeights.chatRows ?? []).length >= 2 && rowHeights.chatRows.every((height) => height === 32), rowHeights.chatRows);
  for (const name of Object.keys(VIEWPORTS)) {
    const tops = rowHeights[`composerTops ${name}`] ?? [];
    check(`the composer's controls share one row (${name})`, tops.length === 2 && tops[0] >= 0 && Math.abs(tops[0] - tops[1]) <= 4, tops);
  }
  const sideways = Object.entries(overflow).filter(([, value]) => value.pageScrollsSideways).map(([key]) => key);
  check("no page scrolls sideways", sideways.length === 0, sideways);
  const clipped = Object.fromEntries(Object.entries(overflow).map(([key, value]) => [key, value.clippedButtons] as const).filter(([, list]) => list.length));
  const clippedBefore: Record<string, Overflow> = before.length ? JSON.parse(readFileSync(beforeFile!, "utf8")).notes?.overflow ?? {} : {};
  const newlyClipped = Object.entries(clipped).flatMap(([key, list]) => list.filter((text) => !(clippedBefore[key]?.clippedButtons ?? []).includes(text)).map((text) => `${key}: ${text}`));
  check("no button cuts off its words that did not before", newlyClipped.length === 0, { clipped, newlyClipped });
} catch (error) {
  check("ran", false, String(error));
} finally {
  passed = await app.finish();
}
process.exit(passed ? 0 : 1);
