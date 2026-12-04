// Settings with less text: every section photographed, its words counted, and every control still there and working.
// Failure inventory: README.md. Run `pnpm build` first.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { perry, sleep } from "../engine-acp/harness";

/**
 * A fresh production Perry on a spare port (no real runner or engine). A stand-in computer checks in and reports
 * two engines, a saved login is added, and the dashboard opens in headless Chrome. For every Settings section it
 *   1. photographs the section whole, in light and dark, at 1280 wide and at a phone's 390 (touch);
 *   2. counts the words the section shows (its column only: not the nav, not tips that open on hover);
 *   3. lists its controls (buttons, links, switches, selects, inputs, radios, checkboxes) by role and name.
 * Then it changes a sample of each kind of control, reloads, and checks the change held: a switch, a select, a
 * segmented choice, a text field, a radio, a key and a form. With `--before <result.json>` (the same run on main)
 * it prints the word table side by side and fails if any section lost a control of some role.
 */
const args = process.argv.slice(2);
const beforeAt = args.indexOf("--before");
const beforeFile = beforeAt >= 0 ? args.splice(beforeAt, 2)[1] : undefined;
const output = resolve(args[0] ?? "node_modules/.cache/settings-declutter");

const SECTIONS = ["general", "engines", "usage", "computers", "devices", "chats", "notifications", "desktop-pet",
  "telegram", "whatsapp", "people", "access", "logins", "security", "internet", "activity"] as const;
type Viewport = "desktop" | "phone";
const VIEWPORTS: Record<Viewport, { width: number; height: number; mobile: boolean }> = {
  desktop: { width: 1280, height: 800, mobile: false },
  phone: { width: 390, height: 844, mobile: true },
};
const RUNNER_TOKEN = "settings-declutter-runner";
const WORKDIR = "/Users/someone/Documents/projects/a-folder-with-a-very-long-name/and-another-one-inside-it/perry";

const app = await perry({ name: "settings-declutter", outDir: output, engine: null, runnerEnv: () => ({}),
  env: { PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", GEMINI_API_KEY: "", GROQ_API_KEY: "" } });
const { BASE, KEY, check, notes, call, until } = app;
app.start("server");
let passed = false;
let heartbeat: ReturnType<typeof setInterval> | undefined;
try {
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok), "production server");
  await call("dashboard:skipOnboarding", { key: KEY });
  // A computer that checks in and reports Codex signed in and Claude Code signed out, kept online by checking in again.
  await call("runner:createToken", { name: "Studio Mac", token: RUNNER_TOKEN });
  const checkIn = () => call("runner:checkIn", { token: RUNNER_TOKEN, platform: "darwin", hostname: "studio", workdir: WORKDIR });
  await checkIn();
  heartbeat = setInterval(() => void checkIn().catch(() => {}), 20_000);
  await call("engines:report", { token: RUNNER_TOKEN, engines: [
    { kind: "codex", installed: true, version: "0.130.0", signedIn: true, auth: { type: "chatgpt", label: "ChatGPT", email: "owner@example.com", plan: "pro" }, models: [] },
    { kind: "claude", installed: true, version: "2.1.0", signedIn: false, auth: {}, models: [] },
  ] });
  await call("dashboard:setDefaultEngine", { key: KEY, engine: "codex" });
  await call("dashboard:saveToVault", { key: KEY, label: "A shop with a rather long name for its login", url: "https://accounts.example.com/a/very/long/path/to/the/sign-in/page?with=query", username: "a.rather.long.username.for.this.shop", value: "hunter2" });

  const browser = await app.openBrowser();
  const evaluate = browser.evaluate as (expression: string, timeoutMs?: number) => Promise<any>;
  const send = browser.send as (method: string, params?: object, timeoutMs?: number) => Promise<any>;

  const viewport = async (name: Viewport, scheme: "light" | "dark" = "light", height?: number) => {
    const size = VIEWPORTS[name];
    await send("Emulation.setDeviceMetricsOverride", { width: size.width, height: height ?? size.height, deviceScaleFactor: name === "phone" ? 2 : 1, mobile: size.mobile });
    await send("Emulation.setTouchEmulationEnabled", { enabled: size.mobile });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: "reduce" }] });
  };
  /** The section's own column: the last child of the grid that holds the nav. */
  const CONTENT = `(() => { const nav = document.querySelector('nav[aria-label="Settings"]'); return nav?.parentElement?.lastElementChild ?? null; })()`;
  const open = async (section: string) => {
    // A navigation that hangs is held by a "Leave page?" prompt (a field still saving): accept it, and say so.
    await send("Page.navigate", { url: `${BASE}/settings/${section}` }, 15_000).catch(async (error) => {
      const prompt = await send("Page.handleJavaScriptDialog", { accept: true }).then(() => true, () => false);
      ((notes.heldNavigations ??= []) as unknown[]).push({ section, prompt, error: String(error) });
      if (!prompt) await send("Page.navigate", { url: `${BASE}/settings/${section}` });
    });
    await until(() => evaluate(`document.readyState === "complete" && Boolean(${CONTENT}) && !${CONTENT}.querySelector('[data-slot=skeleton]') && !/Loading|Checking who can reach|Checking access/.test(${CONTENT}.innerText)`), `/settings/${section} loaded`, 45);
    await sleep(1200);
  };

  // 1. Photographs, before anything is changed.
  for (const name of Object.keys(VIEWPORTS) as Viewport[]) {
    for (const scheme of ["light", "dark"] as const) {
      await viewport(name, scheme);
      for (const section of SECTIONS) {
        await open(section);
        // As tall as the section, so the whole of it is in one picture.
        const height = await evaluate(`(() => { const el = ${CONTENT}; const top = el.getBoundingClientRect().top + (document.scrollingElement?.scrollTop ?? 0); return Math.ceil(top + el.scrollHeight + 48); })()`);
        await viewport(name, scheme, Math.min(Math.max(height, VIEWPORTS[name].height), 7000));
        await sleep(500);
        const image = await send("Page.captureScreenshot", { format: "jpeg", quality: 82 }) as { data: string };
        writeFileSync(join(output, `${section}-${scheme}-${name}.jpg`), Buffer.from(image.data, "base64"));
        await viewport(name, scheme);
      }
    }
  }

  // 2 and 3. Words and controls, at the desktop width in light.
  await viewport("desktop");
  const words: Record<string, number> = {};
  const texts: Record<string, string> = {};
  const controls: Record<string, string[]> = {};
  const overflow: Record<string, boolean> = {};
  for (const section of SECTIONS) {
    await open(section);
    const read = await evaluate(`(() => {
      const root = ${CONTENT};
      const text = root.innerText;
      const nameOf = (el) => {
        const by = el.getAttribute("aria-labelledby");
        const label = el.getAttribute("aria-label") || (by && by.split(" ").map((id) => document.getElementById(id)?.innerText ?? "").join(" "))
          || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')?.innerText) || el.closest("label")?.innerText
          || el.getAttribute("placeholder") || el.innerText || el.getAttribute("title") || "";
        return label.replace(/\\s+/g, " ").trim().slice(0, 60);
      };
      const roleOf = (el) => el.getAttribute("role") || (el.tagName === "A" ? "link" : el.tagName === "INPUT" ? "input:" + (el.type || "text") : el.tagName.toLowerCase());
      const found = [...root.querySelectorAll('button, a[href], input:not([type=hidden]), textarea, select, [role=switch], [role=combobox], [role=radio], [role=checkbox]')]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.closest('[aria-hidden="true"]'); })
        .map((el) => roleOf(el) + " · " + nameOf(el));
      return { text, controls: found, sideways: document.documentElement.scrollWidth > innerWidth + 1 };
    })()`);
    texts[section] = read.text;
    words[section] = (read.text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.\-@/:]*/gu) ?? []).length;
    controls[section] = read.controls;
    overflow[`desktop ${section}`] = read.sideways;
  }
  await viewport("phone");
  for (const section of SECTIONS) {
    await open(section);
    overflow[`phone ${section}`] = await evaluate(`document.documentElement.scrollWidth > innerWidth + 1`);
  }
  await viewport("desktop");
  notes.words = words;
  notes.texts = texts;
  notes.controls = controls;
  check("no Settings section scrolls sideways, at either width", Object.values(overflow).every((value) => !value), Object.keys(overflow).filter((key) => overflow[key]));

  // 4. A sample of each kind of control: change it, reload, and see the change held.
  /** The element, found by its role and accessible name, in the section's column. */
  const FIND = `((selector, name) => {
    const root = ${CONTENT} ?? document;
    const visible = (el) => el.getBoundingClientRect().width > 0;
    const norm = (text) => (text || "").replace(/\\s+/g, " ").trim().toLowerCase();
    const nameOf = (el) => norm(el.getAttribute("aria-label") || (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')?.innerText) || el.closest("label")?.innerText || el.innerText);
    const direct = [...root.querySelectorAll(selector)].find((el) => visible(el) && nameOf(el).startsWith(name.toLowerCase()));
    if (direct) return direct;
    // A label beside its control (<label for>): the control may be a hidden input next to the element with the role.
    const label = [...root.querySelectorAll("label")].find((el) => visible(el) && norm(el.innerText).startsWith(name.toLowerCase()));
    const control = label?.control ?? (label?.htmlFor ? document.getElementById(label.htmlFor) : null);
    if (!control) return null;
    if (control.matches(selector) && visible(control)) return control;
    return [control.parentElement, control.parentElement?.parentElement].map((box) => box && [...box.querySelectorAll(selector)].find(visible)).find(Boolean) ?? null;
  })`;
  const click = async (selector: string, name: string, scope: "content" | "page" = "content") => {
    const point = await evaluate(`(() => { const el = ${scope === "content" ? `${FIND}(${JSON.stringify(selector)}, ${JSON.stringify(name)})` : `[...document.querySelectorAll(${JSON.stringify(selector)})].find((el) => el.getBoundingClientRect().width > 0 && el.innerText.trim().toLowerCase().startsWith(${JSON.stringify(name.toLowerCase())}))`}; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!point) throw new Error(`not found: ${selector} "${name}"`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
    await sleep(500);
  };
  const state = (selector: string, name: string, read: string) => evaluate(`(() => { const el = ${FIND}(${JSON.stringify(selector)}, ${JSON.stringify(name)}); return el ? (${read})(el) : null; })()`);
  const checked = (name: string) => state("[role=switch]", name, `(el) => el.getAttribute("aria-checked") === "true" || el.hasAttribute("data-checked")`);
  const shown = (name: string) => state("[role=combobox]", name, `(el) => el.innerText.trim()`);
  const type = async (text: string) => {
    for (const char of text) await send("Input.dispatchKeyEvent", { type: "keyDown", text: char, key: char, unmodifiedText: char });
  };
  const key = async (name: "Enter" | "Escape" | "Tab", code: number) => {
    // Enter submits a form only when its key event carries the character too.
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code, ...(name === "Enter" ? { text: "\r" } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code });
  };
  const trial = async (name: string, run: () => Promise<boolean>, note?: () => Promise<unknown>) => {
    try { check(name, await run(), note ? await note() : undefined); }
    catch (error) { check(name, false, String(error)); }
  };
  const flipSwitch = (section: string, label: string) => trial(`${section}: the "${label}" switch saves`, async () => {
    await open(section);
    const was = await checked(label);
    if (was === null) throw new Error(`no switch "${label}"`);
    await click("[role=switch]", label);
    await until(async () => (await checked(label)) === !was, `${label} flips`, 10);
    await sleep(800);
    await open(section);
    const now = await checked(label);
    // Put it back, so the photographs of a later run start the same (only if the change held).
    if (now !== was) { await click("[role=switch]", label); await sleep(800); }
    return now === !was;
  });
  const pick = (section: string, label: string, option: string) => trial(`${section}: the "${label}" select saves`, async () => {
    await open(section);
    await click("[role=combobox]", label);
    await click("[role=option]", option, "page");
    await until(async () => (await shown(label))?.startsWith(option), `${label} shows ${option}`, 10);
    await sleep(800);
    await open(section);
    return Boolean((await shown(label))?.startsWith(option));
  });

  // Switches.
  await flipSwitch("general", "Install updates overnight");
  await flipSwitch("general", "Share usage diagnostics");
  await flipSwitch("notifications", "Quiet hours");
  await flipSwitch("chats", "Settle idle chats");
  await flipSwitch("desktop-pet", "Screen access in chats");
  await flipSwitch("desktop-pet", "Meeting heads-ups");
  // Selects.
  await pick("general", "Archive after", "1 year");
  await pick("notifications", "Daily limit", "5 a day");
  await pick("access", "Access for new chats", "Auto");
  // A segmented choice: the theme, kept in this browser.
  await trial("general: the Theme choice saves", async () => {
    await open("general");
    await click("[role=group] button, [role=radiogroup] button, [data-slot=toggle-group-item]", "Dark");
    await until(() => evaluate(`document.documentElement.classList.contains("dark")`), "dark theme", 10);
    await open("general");
    const dark = await evaluate(`document.documentElement.classList.contains("dark")`);
    await click("[role=group] button, [role=radiogroup] button, [data-slot=toggle-group-item]", "System");
    await sleep(500);
    return dark;
  });
  // A text field, saved as you type.
  await trial("general: the assistant's Name saves", async () => {
    await open("general");
    await click("input", "Name");
    await evaluate(`document.getElementById("identity-name").select(), true`);
    await type("Platy");
    await key("Enter", 13);
    await until(async () => (await call<{ name: string }>("dashboard:getPersona", { key: KEY })).name === "Platy", "the name saved", 15);
    await open("general");
    return (await evaluate(`document.getElementById("identity-name")?.value`)) === "Platy";
  });
  // A radio: the default engine.
  await trial("engines: choosing the default engine saves", async () => {
    await open("engines");
    await click("[role=radio]", "Claude Code");
    await until(async () => (await call<string>("dashboard:getDefaultEngine", { key: KEY })) === "claude", "default engine saved", 10);
    await open("engines");
    const on = await state("[role=radio]", "Claude Code", `(el) => el.getAttribute("aria-checked") === "true" || el.hasAttribute("data-checked")`);
    await call("dashboard:setDefaultEngine", { key: KEY, engine: "codex" });
    return Boolean(on);
  });
  // A key: saved, shown as set, and cleared.
  await trial("engines: a key saves and clears", async () => {
    await open("engines");
    await click("input", "Gemini");
    await type("AIzaFakeKeyForTheSettingsCheck1234");
    await key("Enter", 13);
    await until(() => evaluate(`Boolean(document.querySelector('[data-key="GEMINI_API_KEY"]')?.innerText.includes("1234"))`), "key shows as set", 15);
    await open("engines");
    const set = await evaluate(`Boolean(document.querySelector('[data-key="GEMINI_API_KEY"]')?.innerText.includes("1234"))`);
    await click("[data-key=GEMINI_API_KEY] button", "Clear", "page");
    await click("[role=alertdialog] button, [data-slot=alert-dialog-content] button", "Clear", "page");
    await until(() => evaluate(`!document.querySelector('[data-key="GEMINI_API_KEY"]')?.innerText.includes("1234")`), "key cleared", 15);
    return set;
  });
  // A form: a login added, kept, then deleted.
  await trial("logins: a login is added, kept and deleted", async () => {
    await open("logins");
    await click("input", "Name");
    await type("Settings check");
    await click("input", "Password");
    await type("not-a-real-password");
    await click("button", "Add login");
    await until(() => evaluate(`${CONTENT}.innerText.includes("Settings check")`), "login listed", 15);
    await open("logins");
    const kept = await evaluate(`${CONTENT}.innerText.includes("Settings check")`);
    const row = `[...${CONTENT}.querySelectorAll("li")].find((li) => li.innerText.includes("Settings check"))`;
    await evaluate(`(() => { const li = ${row}; [...li.querySelectorAll("button")].find((b) => /^delete/i.test(b.getAttribute("aria-label") || b.innerText.trim()))?.setAttribute("data-e2e-delete", ""); return true; })()`);
    await click("[data-e2e-delete]", "", "page");
    await click("[role=alertdialog] button, [data-slot=alert-dialog-content] button", "Delete", "page");
    await until(() => evaluate(`!${CONTENT}.innerText.includes("Settings check")`), "login deleted", 15);
    return kept;
  });
  // Keyboard: Tab reaches the section's controls, each with a visible focus ring.
  await trial("general: Tab moves through the controls with a visible focus ring", async () => {
    await open("general");
    await evaluate(`document.getElementById("identity-name").focus()`);
    const rings: boolean[] = [];
    for (let i = 0; i < 6; i++) {
      await key("Tab", 9);
      await sleep(150);
      rings.push(await evaluate(`(() => { const el = document.activeElement; if (!el || el === document.body) return false; const cs = getComputedStyle(el); return cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0 || cs.boxShadow !== "none"; })()`));
    }
    notes.focusRings = rings;
    return rings.filter(Boolean).length >= 5;
  });

  // 5. Against the run on main: the word table, and no section without a control it had.
  // An earlier run that stopped before counting has no words to compare with: then the table has one column.
  const earlier = beforeFile && existsSync(beforeFile) ? JSON.parse(readFileSync(beforeFile, "utf8")).notes : null;
  const before = earlier?.words ? earlier : null;
  const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, n) => sum + n, 0);
  const lines = SECTIONS.map((section) => {
    const was = before?.words?.[section];
    const cut = was ? `${Math.round((1 - words[section] / was) * 100)}%` : "";
    return `| ${section} | ${before ? `${was ?? "—"} | ` : ""}${words[section]} |${before ? ` ${cut} |` : ""}`;
  });
  const table = [
    `| Section | ${before ? "Words before | Words after | Cut |" : "Words |"}`,
    `| --- | ${before ? "--- | --- | --- |" : "--- |"}`,
    ...lines,
    `| **All** | ${before ? `**${total(before.words)}** | **${total(words)}** | **${Math.round((1 - total(words) / total(before.words)) * 100)}%** |` : `**${total(words)}** |`}`,
  ].join("\n");
  console.log(`\n${table}\n`);
  writeFileSync(join(output, "table.md"), `${table}\n`);
  if (before?.controls) {
    const roles = (list: string[]) => list.reduce<Record<string, number>>((counts, item) => { const role = item.split(" · ")[0]; counts[role] = (counts[role] ?? 0) + 1; return counts; }, {});
    const lost: Record<string, Record<string, string>> = {};
    const renamed: Record<string, { gone: string[]; new: string[] }> = {};
    for (const section of SECTIONS) {
      const was = roles(before.controls[section] ?? []);
      const now = roles(controls[section]);
      // A link is not a setting: an explanatory link that went with its sentence is not a lost control.
      for (const role of Object.keys(was)) if (role !== "link" && (now[role] ?? 0) < was[role]) (lost[section] ??= {})[role] = `${was[role]} → ${now[role] ?? 0}`;
      const gone = (before.controls[section] ?? []).filter((item: string) => !controls[section].includes(item));
      const added = controls[section].filter((item) => !(before.controls[section] ?? []).includes(item));
      if (gone.length || added.length) renamed[section] = { gone, new: added };
    }
    notes.controlChanges = renamed;
    check("every section keeps every kind of control it had", Object.keys(lost).length === 0, lost);
  }
} catch (error) {
  check("ran", false, String(error));
} finally {
  if (heartbeat) clearInterval(heartbeat);
  passed = await app.finish();
}
process.exit(passed ? 0 : 1);
