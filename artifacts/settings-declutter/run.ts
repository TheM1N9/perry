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
 * segmented choice, a text field, a dropdown, a key and a form. With `--before <result.json>` (the same run on main)
 * it prints the word table side by side and fails if any section lost a control of some role.
 */
const args = process.argv.slice(2);
const beforeAt = args.indexOf("--before");
// `--before` with no path after it is a path that can't be read (checked below), not no --before.
const beforeFile = beforeAt >= 0 ? (args.splice(beforeAt, 2)[1] ?? "") : undefined;
const output = resolve(args[0] ?? "node_modules/.cache/settings-declutter");

const SECTIONS = ["general", "engines", "devices", "chats", "notifications", "desktop-pet",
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
  const reportEngines = (claude: boolean) => call("engines:report", { token: RUNNER_TOKEN, engines: [
    { kind: "codex", installed: true, version: "9.0.0", signedIn: true, auth: { type: "chatgpt", label: "ChatGPT", email: "owner@example.com", plan: "pro" }, models: [] },
    { kind: "claude", installed: true, version: "9.0.0", signedIn: claude, auth: claude ? { type: "claudeai", label: "Claude", email: "owner@example.com", plan: "max" } : {}, models: [] },
  ] });
  await reportEngines(false);
  await call("dashboard:setDefaultEngine", { key: KEY, engine: "codex" });
  await call("dashboard:saveToVault", { key: KEY, label: "A shop with a rather long name for its login", url: "https://accounts.example.com/a/very/long/path/to/the/sign-in/page?with=query", username: "a.rather.long.username.for.this.shop", value: "hunter2" });

  const browser = await app.openBrowser();
  const send = browser.send as (method: string, params?: object, timeoutMs?: number) => Promise<any>;
  /**
   * Runs `fn` in the page with `args`, as Playwright's page.evaluate(fn, arg) does: the function's own source and
   * its arguments as values, never code built from them. `fn` sees only the page and what it is given.
   */
  const inPage = async <A extends unknown[], R>(fn: (...args: A) => R, ...args: A): Promise<Awaited<R>> => {
    const { result: global } = await send("Runtime.evaluate", { expression: "globalThis" });
    const result = await send("Runtime.callFunctionOn", { functionDeclaration: fn.toString(), objectId: global.objectId,
      arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };

  const viewport = async (name: Viewport, scheme: "light" | "dark" = "light", height?: number) => {
    const size = VIEWPORTS[name];
    await send("Emulation.setDeviceMetricsOverride", { width: size.width, height: height ?? size.height, deviceScaleFactor: name === "phone" ? 2 : 1, mobile: size.mobile });
    await send("Emulation.setTouchEmulationEnabled", { enabled: size.mobile });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: "reduce" }] });
  };
  /**
   * Puts the page's helpers on it, once it has loaded (a navigation clears them): `__column()` is the section's own
   * column, the last child of the grid that holds the nav; `__find(selector, name)` is the element there by its role
   * and accessible name.
   */
  const helpers = () => {
    const page = globalThis as unknown as Helpers;
    page.__column = () => (document.querySelector('nav[aria-label="Settings"]')?.parentElement?.lastElementChild as HTMLElement | null) ?? null;
    page.__find = (selector, name) => {
      const root = page.__column() ?? document.body;
      const wanted = name.toLowerCase();
      const visible = (el: Element) => el.getBoundingClientRect().width > 0;
      const norm = (text: string | null | undefined) => (text || "").replace(/\s+/g, " ").trim().toLowerCase();
      const nameOf = (el: HTMLElement) => norm(el.getAttribute("aria-label") || (el.id && (document.querySelector(`label[for="${CSS.escape(el.id)}"]`) as HTMLElement | null)?.innerText) || el.closest("label")?.innerText || el.innerText);
      const direct = [...root.querySelectorAll<HTMLElement>(selector)].find((el) => visible(el) && nameOf(el).startsWith(wanted));
      if (direct) return direct;
      // A label beside its control (<label for>): the control may be a hidden input next to the element with the role.
      const label = [...root.querySelectorAll("label")].find((el) => visible(el) && norm(el.innerText).startsWith(wanted));
      const control = (label?.control ?? (label?.htmlFor ? document.getElementById(label.htmlFor) : null)) as HTMLElement | null;
      if (!control) return null;
      if (control.matches(selector) && visible(control)) return control;
      return [control.parentElement, control.parentElement?.parentElement].map((box) => box && [...box.querySelectorAll<HTMLElement>(selector)].find(visible)).find(Boolean) ?? null;
    };
    return true;
  };
  type Helpers = { __column: () => HTMLElement | null; __find: (selector: string, name: string) => HTMLElement | null };
  const open = async (section: string) => {
    // A navigation that hangs is held by a "Leave page?" prompt (a field still saving): accept it, and say so.
    await send("Page.navigate", { url: `${BASE}/settings/${section}` }, 15_000).catch(async (error) => {
      const prompt = await send("Page.handleJavaScriptDialog", { accept: true }).then(() => true, () => false);
      ((notes.heldNavigations ??= []) as unknown[]).push({ section, prompt, error: String(error) });
      if (!prompt) await send("Page.navigate", { url: `${BASE}/settings/${section}` });
    });
    await until(() => inPage(() => {
      const column = document.querySelector('nav[aria-label="Settings"]')?.parentElement?.lastElementChild as HTMLElement | null;
      return document.readyState === "complete" && Boolean(column) && !column!.querySelector("[data-slot=skeleton]") && !/Loading|Checking who can reach|Checking access/.test(column!.innerText);
    }), `/settings/${section} loaded`, 45);
    await inPage(helpers);
    await sleep(1200);
  };

  const click = async (selector: string, name: string, scope: "content" | "page" = "content") => {
    const point = await inPage((selector: string, name: string, scope: "content" | "page") => {
      const el = scope === "content" ? (globalThis as unknown as Helpers).__find(selector, name)
        : [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.getBoundingClientRect().width > 0 && el.innerText.trim().toLowerCase().startsWith(name.toLowerCase()));
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, selector, name, scope);
    if (!point) throw new Error(`not found: ${selector} "${name}"`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
    await sleep(500);
  };
  /** Whether the element is on (a switch or radio), or the text it shows (a select); null when it isn't there. */
  const state = (selector: string, name: string, read: "on" | "text") => inPage((selector: string, name: string, read: "on" | "text") => {
    const el = (globalThis as unknown as Helpers).__find(selector, name);
    if (!el) return null;
    return read === "on" ? el.getAttribute("aria-checked") === "true" || el.hasAttribute("data-checked") : el.innerText.trim();
  }, selector, name, read);
  const checked = (name: string) => state("[role=switch]", name, "on") as Promise<boolean | null>;
  const shown = (name: string) => state("[role=combobox]", name, "text") as Promise<string | null>;

  // 1. Photographs, before anything is changed.
  for (const name of Object.keys(VIEWPORTS) as Viewport[]) {
    for (const scheme of ["light", "dark"] as const) {
      await viewport(name, scheme);
      for (const section of SECTIONS) {
        await open(section);
        // As tall as the section, so the whole of it is in one picture.
        const height = await inPage(() => {
          const el = (globalThis as unknown as Helpers).__column()!;
          return Math.ceil(el.getBoundingClientRect().top + (document.scrollingElement?.scrollTop ?? 0) + el.scrollHeight + 48);
        });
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
    const read = await inPage(() => {
      const root = (globalThis as unknown as Helpers).__column()!;
      const nameOf = (el: HTMLElement) => {
        const by = el.getAttribute("aria-labelledby");
        const label = el.getAttribute("aria-label") || (by && by.split(" ").map((id) => document.getElementById(id)?.innerText ?? "").join(" "))
          || (el.id && (document.querySelector(`label[for="${CSS.escape(el.id)}"]`) as HTMLElement | null)?.innerText) || el.closest("label")?.innerText
          || el.getAttribute("placeholder") || el.innerText || el.getAttribute("title") || "";
        return label.replace(/\s+/g, " ").trim().slice(0, 60);
      };
      const roleOf = (el: HTMLElement) => el.getAttribute("role") || (el.tagName === "A" ? "link" : el.tagName === "INPUT" ? `input:${(el as HTMLInputElement).type || "text"}` : el.tagName.toLowerCase());
      const found = [...root.querySelectorAll<HTMLElement>("button, a[href], input:not([type=hidden]), textarea, select, [role=switch], [role=combobox], [role=radio], [role=checkbox]")]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.closest('[aria-hidden="true"]'); })
        .map((el) => `${roleOf(el)} · ${nameOf(el)}`);
      return { text: root.innerText, controls: found, sideways: document.documentElement.scrollWidth > innerWidth + 1 };
    });
    texts[section] = read.text;
    words[section] = (read.text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.\-@/:]*/gu) ?? []).length;
    controls[section] = read.controls;
    overflow[`desktop ${section}`] = read.sideways;
  }
  await viewport("phone");
  for (const section of SECTIONS) {
    await open(section);
    overflow[`phone ${section}`] = await inPage(() => document.documentElement.scrollWidth > innerWidth + 1);
  }
  // The narrowest phone, 320 wide: nothing sideways, and every switch still beside its name.
  await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
  const apart: Record<string, string[]> = {};
  for (const section of SECTIONS) {
    await open(section);
    // Diagnostics, once turned on, puts Reload beside its switch: the widest switch row there is.
    // A switch that can't be found here shows as a failed check below, not a stopped run.
    const diagnostics = section === "general" && await click("[role=switch]", "Share usage diagnostics").then(() => true, () => false);
    if (section === "general" && !diagnostics) apart.general = ["Share usage diagnostics (not found)"];
    const narrow = await inPage(() => ({
      sideways: document.documentElement.scrollWidth > innerWidth + 1,
      // A switch row's switch starts above the bottom of its name's line: the two share a line.
      apart: [...document.querySelectorAll<HTMLElement>("[data-slot=setting-row]")].flatMap((row) => {
        const toggle = row.querySelector("[data-slot=setting-control] [role=switch]");
        const name = row.querySelector("label, p");
        if (!toggle || !name || toggle.getBoundingClientRect().width === 0) return [];
        return toggle.getBoundingClientRect().top < name.getBoundingClientRect().bottom ? [] : [(name as HTMLElement).innerText.trim()];
      }),
    }));
    if (diagnostics) await click("[role=switch]", "Share usage diagnostics").catch(() => {});
    overflow[`narrow ${section}`] = narrow.sideways;
    if (narrow.apart.length) apart[section] = [...(apart[section] ?? []), ...narrow.apart];
  }
  check("at 320 wide every switch stays beside its name", Object.keys(apart).length === 0, Object.keys(apart).length ? apart : undefined);
  await viewport("desktop");
  notes.words = words;
  notes.texts = texts;
  notes.controls = controls;
  check("no Settings section scrolls sideways, at 1280, 390 or 320", Object.values(overflow).every((value) => !value), Object.keys(overflow).filter((key) => overflow[key]));

  // 4. A sample of each kind of control: change it, reload, and see the change held.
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
    await until(async () => Boolean((await shown(label))?.startsWith(option)), `${label} shows ${option}`, 10);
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
    const isDark = () => inPage(() => document.documentElement.classList.contains("dark"));
    await until(isDark, "dark theme", 10);
    await open("general");
    const dark = await isDark();
    await click("[role=group] button, [role=radiogroup] button, [data-slot=toggle-group-item]", "System");
    await sleep(500);
    return dark;
  });
  // A text field, saved as you type.
  await trial("general: the assistant's Name saves", async () => {
    await open("general");
    await click("input", "Name");
    await inPage(() => (document.getElementById("identity-name") as HTMLInputElement).select());
    // The page hears the server take the name in the answer to its own save request.
    // Waited on as it comes, not polled: a poll's pause would outlast the time the prompt used to come in.
    let sent = "";
    let answered!: () => void;
    const answer = new Promise<void>((resolve) => { answered = resolve; });
    const stops = [
      browser.on("Network.requestWillBeSent", (params) => { if (String(params.request.postData ?? "").includes("dashboard:saveIdentity")) sent = params.requestId; }),
      browser.on("Network.loadingFinished", (params) => { if (params.requestId === sent) answered(); }),
    ];
    await send("Network.enable");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await type("Platy");
      await key("Enter", 13);
      await Promise.race([answer, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("the page never had the server's answer")), 15_000); })]);
    } finally {
      clearTimeout(timer);
      for (const stop of stops) stop();
      await send("Network.disable").catch(() => {});
    }
    const saved = (await call<{ name: string }>("dashboard:getPersona", { key: KEY })).name === "Platy";
    // Leaving as soon as the page knows the name is saved must not ask "Leave page?" (issue #480). The page fetches
    // its queries again for a few hundred ms after a save; the prompt used to come in that time.
    await sleep(50);
    const held = ((notes.heldNavigations ?? []) as unknown[]).length;
    await open("general");
    check("general: leaving once the Name is saved asks nothing", ((notes.heldNavigations ?? []) as unknown[]).length === held);
    return saved && (await inPage(() => (document.getElementById("identity-name") as HTMLInputElement | null)?.value)) === "Platy";
  });
  // A dropdown of the engines signed in: the default engine.
  await trial("engines: choosing the default engine saves", async () => {
    await reportEngines(true);
    await open("engines");
    await click("[role=combobox]", "Default engine");
    await click("[role=option]", "Claude Code", "page");
    await until(async () => (await call<string>("dashboard:getDefaultEngine", { key: KEY })) === "claude", "default engine saved", 10);
    await open("engines");
    const now = await shown("Default engine");
    await call("dashboard:setDefaultEngine", { key: KEY, engine: "codex" });
    return now === "Claude Code";
  });
  // A key: saved, shown as set, and cleared.
  await trial("engines: a key saves and clears", async () => {
    await open("engines");
    await click("input", "Gemini");
    await type("AIzaFakeKeyForTheSettingsCheck1234");
    await key("Enter", 13);
    const keySet = () => inPage(() => Boolean((document.querySelector('[data-key="GEMINI_API_KEY"]') as HTMLElement | null)?.innerText.includes("1234")));
    await until(keySet, "key shows as set", 15);
    await open("engines");
    const set = await keySet();
    await click("[data-key=GEMINI_API_KEY] button", "Clear", "page");
    await click("[role=alertdialog] button, [data-slot=alert-dialog-content] button", "Clear", "page");
    await until(async () => !(await keySet()), "key cleared", 15);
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
    const listed = () => inPage(() => (globalThis as unknown as Helpers).__column()?.innerText.includes("Settings check") ?? false);
    await until(listed, "login listed", 15);
    await open("logins");
    const kept = await listed();
    await inPage(() => {
      const li = [...((globalThis as unknown as Helpers).__column()?.querySelectorAll("li") ?? [])].find((item) => item.innerText.includes("Settings check"));
      [...(li?.querySelectorAll("button") ?? [])].find((button) => /^delete/i.test(button.getAttribute("aria-label") || button.innerText.trim()))?.setAttribute("data-e2e-delete", "");
    });
    await click("[data-e2e-delete]", "", "page");
    await click("[role=alertdialog] button, [data-slot=alert-dialog-content] button", "Delete", "page");
    await until(async () => !(await listed()), "login deleted", 15);
    return kept;
  });
  // Keyboard: Tab reaches the section's controls, each with a visible focus ring.
  await trial("general: Tab moves through the controls with a visible focus ring", async () => {
    await open("general");
    await inPage(() => document.getElementById("identity-name")?.focus());
    const rings: boolean[] = [];
    for (let i = 0; i < 6; i++) {
      await key("Tab", 9);
      await sleep(150);
      rings.push(await inPage(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return false;
        const style = getComputedStyle(el);
        return (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== "none";
      }));
    }
    notes.focusRings = rings;
    return rings.filter(Boolean).length >= 5;
  });

  // 5. Against the run on main: the word table, and no section without a control it had.
  // Without --before the table has one column. A --before that can't be read, or has no counts, is a failed check.
  let before: { words: Record<string, number>; controls?: Record<string, string[]> } | null = null;
  if (beforeFile !== undefined) {
    let problem = "";
    try {
      const earlier = existsSync(beforeFile) ? JSON.parse(readFileSync(beforeFile, "utf8")).notes : null;
      if (earlier?.words && earlier?.controls) before = earlier;
      else problem = !beforeFile ? "no path given" : !existsSync(beforeFile) ? "no such file" : "it has no word or control counts";
    } catch (error) { problem = String(error); }
    check("the --before run can be compared with", Boolean(before), problem ? `${beforeFile}: ${problem}` : undefined);
  }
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
    const earlier = before.controls;
    const roles = (list: string[]) => list.reduce<Record<string, number>>((counts, item) => { const role = item.split(" · ")[0]; counts[role] = (counts[role] ?? 0) + 1; return counts; }, {});
    const lost: Record<string, Record<string, string>> = {};
    const renamed: Record<string, { gone: string[]; new: string[] }> = {};
    for (const section of SECTIONS) {
      const was = roles(earlier[section] ?? []);
      const now = roles(controls[section]);
      // A link is not a setting: an explanatory link that went with its sentence is not a lost control.
      for (const role of Object.keys(was)) if (role !== "link" && (now[role] ?? 0) < was[role]) (lost[section] ??= {})[role] = `${was[role]} → ${now[role] ?? 0}`;
      const gone = (earlier[section] ?? []).filter((item: string) => !controls[section].includes(item));
      const added = controls[section].filter((item) => !(earlier[section] ?? []).includes(item));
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
