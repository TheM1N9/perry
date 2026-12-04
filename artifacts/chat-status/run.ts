/**
 * The sidebar's chat status labels against one throwaway Perry: a chat in each state, made through the backend
 * with the fake Grok agent, the real dashboard in headless Chrome, and screenshots in light and dark at the
 * default and a narrow sidebar width. See README.md.
 *   bun artifacts/chat-status/run.ts <outDir>
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { FAKE_AGENT, perry, REPO, sleep } from "../engine-acp/harness";

const OUT = resolve(process.argv[2] ?? join(REPO, "node_modules", ".cache", "chat-status"));
mkdirSync(OUT, { recursive: true });

// The runner's world: only the fake Grok agent, no real engine, a home of its own.
const world = mkdtempSync(join(tmpdir(), "chat-status-world-"));
const [bin, acp, home] = ["bin", "acp", "home"].map((dir) => join(world, dir));
for (const dir of [bin, acp, home, join(home, ".codex"), join(home, ".claude")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(bin, "grok"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AGENT}" --profile grok "$@"\n`);
chmodSync(join(bin, "grok"), 0o755);
writeFileSync(join(acp, "grok-signed-in"), "yes");

const app = await perry({
  name: "chat-status", outDir: OUT, engine: "grok", host: "127.0.0.1",
  runnerEnv: () => ({
    PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    FAKE_ACP_HOME: acp, FAKE_ACP_LOGIN_MS: "300", PERRY_GROK_COMMAND: `${process.execPath} ${FAKE_AGENT} --profile grok`, PERRY_NPM_REGISTRY: "http://127.0.0.1:9", NO_COLOR: "1",
  }),
  env: {
    PERRY_WAKE_DISABLED: "1", TELEGRAM_BOT_TOKEN: "", COMPOSIO_API_KEY: "", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "", GOOGLE_API_KEY: "", GROQ_API_KEY: "",
    PERRY_EMBED_MODEL: "choose-engine-fixture",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(join(REPO, "artifacts", "choose-engine", "embedding.mjs")).href}`,
  },
});
const { BASE, KEY, check, until, notes } = app;
const call = app.call as <T = unknown>(path: string, args?: Record<string, unknown>) => Promise<T>;

type Summary = { id: string; title: string; status: string; unseen: boolean; workingSince?: number; projectId?: string };
const summaries = () => call<Summary[]>("dashboard:listChats", { key: KEY });
const summary = async (id: string) => (await summaries()).find((chat) => chat.id === id);

const step = async (name: string, run: () => Promise<unknown>) => {
  try { check(name, true, await run()); return true; }
  catch (error) {
    check(name, false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 1500));
    return false;
  }
};

const LONG = "A very long chat title that has to truncate before its status label does, however narrow the sidebar gets";

try {
  app.start("server");
  await until(() => fetch(`${BASE}/api/backend/http/health`).then((r) => r.ok, () => false), "the server", 180);
  app.start("runner");
  await until(async () => (await app.computers()).some((c) => c.online && c.engines.some((e) => e.kind === "grok" && e.signedIn)), "the runner with Grok signed in", 120);
  // Commands wait for the owner: approvals.
  await call("installation:setDefaultAccess", { access: "supervised" });
  await call("dashboard:skipOnboarding", { key: KEY });

  /** A new chat, named, with this message sent in it. */
  const chat = async (title: string, text: string, projectId?: string) => {
    const id = await call<string>("dashboard:createChat", { key: KEY, ...(projectId ? { projectId } : {}) });
    await call("dashboard:sendChat", { key: KEY, id, text });
    await call("dashboard:renameChat", { key: KEY, id, title });
    return id;
  };
  const project = await call<string>("projects:create", { key: KEY, name: "Website launch" });

  const ids: Record<string, string> = {};
  await step("chatsInEveryState", async () => {
    ids.idle = await chat("Idle and read", "hello, idle");
    await until(async () => (await summary(ids.idle))?.status === "idle" && (await summary(ids.idle))?.unseen === true, "the idle chat's reply", 90);
    await call("dashboard:markChatSeen", { key: KEY, id: ids.idle });
    ids.done = await chat("Finished, not opened", "hello, done");
    ids.failed = await chat("Failed reply", "REJECT on purpose");
    // In the project: a failed reply, so its closed folder says "Failed".
    ids.inProject = await chat("Project chat", "REJECT in the project", project);
    ids.approval = await chat("Needs approval", "RUN echo chat-status-e2e");
    await until(async () => {
      const all = await summaries();
      return [ids.done, ids.failed, ids.inProject].every((id) => all.find((c) => c.id === id)?.status !== "running")
        && all.find((c) => c.id === ids.approval)?.status === "needs-approval";
    }, "the quick chats to settle", 90);
    // Last, so the runner (four turns at once) has a free slot for it.
    ids.working = await chat(LONG, "LINGER 900");
    notes.workingTurns = app.turnsOf(ids.working).map((turn) => ({ status: turn.status, createdAt: turn.createdAt, startedAt: turn.startedAt, now: Date.now() }));
    await until(async () => {
      const all = await summaries();
      const of = (id: string) => all.find((c) => c.id === id);
      return of(ids.idle)?.status === "idle" && of(ids.idle)?.unseen === false
        && of(ids.done)?.status === "idle" && of(ids.done)?.unseen === true
        && of(ids.failed)?.status === "error" && of(ids.inProject)?.status === "error"
        && of(ids.approval)?.status === "needs-approval"
        && of(ids.working)?.status === "running" && typeof of(ids.working)?.workingSince === "number";
    }, "a chat in every state", 120).catch(async (error) => {
      notes.summariesAtTimeout = await summaries();
      notes.workingTurnsAtTimeout = app.turnsOf(ids.working).map((turn) => ({ status: turn.status, createdAt: turn.createdAt, startedAt: turn.startedAt, now: Date.now() }));
      throw error;
    });
    notes.workingTurnsAfter = app.turnsOf(ids.working).map((turn) => ({ status: turn.status, createdAt: turn.createdAt, startedAt: turn.startedAt, now: Date.now() }));
    const all = await summaries();
    return Object.fromEntries(Object.entries(ids).map(([name, id]) => {
      const row = all.find((c) => c.id === id)!;
      return [name, { status: row.status, unseen: row.unseen, ...(row.workingSince ? { workingFor: `${Math.round((Date.now() - row.workingSince) / 1000)}s` } : {}) }];
    }));
  });

  const browser = await app.openBrowser();
  const js = <T = unknown>(expression: string) => browser.evaluate(expression) as Promise<T>;
  // The new-chat page, so no listed chat is the open one.
  await browser.send("Page.navigate", { url: `${BASE}/chat` });
  await until(() => js<boolean>(`document.querySelectorAll('[data-sidebar="sidebar"] [data-status]').length >= 5`), "the sidebar's labels", 60);

  /** Each chat row by its link: its label's state and words, and how the title and label sit. */
  type RowView = { status: string | null; text: string; aria: string | null; titleTruncated: boolean; labelWhole: boolean; overlap: boolean; rowHeight: number; titleLeft: number; inside: boolean };
  const rowOf = (id: string) => js<RowView | null>(`(() => {
    const link = document.querySelector('[data-sidebar="sidebar"] a[href="/chat/${id}"]');
    if (!link) return null;
    const title = [...link.querySelectorAll('span')].find((s) => s.classList.contains('flex-1'));
    const label = link.querySelector('[data-status]');
    const row = link.getBoundingClientRect(), t = title.getBoundingClientRect(), l = label?.getBoundingClientRect();
    return {
      status: label?.getAttribute('data-status') ?? null, text: label?.innerText.trim() ?? '', aria: label?.getAttribute('aria-label') ?? null,
      titleTruncated: title.scrollWidth > title.clientWidth,
      labelWhole: !label || label.scrollWidth <= label.clientWidth + 0.5,
      overlap: Boolean(l && l.left < t.right - 0.5),
      inside: !l || (l.right <= row.right + 0.5 && l.left >= row.left),
      rowHeight: row.height, titleLeft: t.left,
    };
  })()`);

  const expectRows = async () => {
    const rows: Record<string, RowView | null> = Object.fromEntries(await Promise.all(Object.entries(ids).filter(([name]) => name !== "inProject").map(async ([name, id]) => [name, await rowOf(id)] as const)));
    assert.equal(rows.idle?.status, null, "an idle, read chat shows nothing");
    assert.deepEqual([rows.done?.status, rows.done?.text], ["unseen", "Done"]);
    assert.deepEqual([rows.failed?.status, rows.failed?.text], ["error", "Failed"]);
    assert.deepEqual([rows.approval?.status, rows.approval?.text], ["needs-approval", "Needs you"]);
    assert.equal(rows.working?.status, "running");
    assert.match(rows.working?.text ?? "", /^\d+(s|m)$/, "the working chat shows how long it has been working");
    assert.match(rows.working?.aria ?? "", /^Working since /);
    for (const [name, row] of Object.entries(rows)) {
      assert.ok(row, `${name}: no row`);
      assert.ok(row.labelWhole, `${name}: its label is cut`);
      assert.ok(!row.overlap, `${name}: its label overlaps the title`);
      assert.ok(row.inside, `${name}: its label spills out of the row`);
    }
    assert.ok(rows.working?.titleTruncated, "the long title is not truncated");
    return rows;
  };
  const folder = () => js<{ folderIcon: boolean; status: string | null; text: string; aria: string | null }>(`(() => {
    const button = [...document.querySelectorAll('[data-sidebar="sidebar"] [aria-label^="Website launch, a project"]')][0];
    const label = button?.querySelector('[data-status]');
    return { folderIcon: Boolean(button?.querySelector('svg.lucide-folder, svg.lucide-folder-open')), status: label?.getAttribute('data-status') ?? null, text: label?.innerText.trim() ?? '', aria: button?.getAttribute('aria-label') ?? null };
  })()`);
  const pet = () => js<{ text: string; aria: string | null; state: string | null }>(`(() => {
    const badge = document.querySelector('[data-sidebar="sidebar"] [data-pet-state]');
    return { text: badge?.innerText.trim() ?? '', aria: badge?.getAttribute('aria-label') ?? null, state: badge?.getAttribute('data-pet-state') ?? null };
  })()`);

  /** The sidebar alone, photographed. */
  const shoot = async (name: string) => {
    await sleep(400);
    const box = await js<{ x: number; y: number; width: number; height: number }>(`(() => { const r = document.querySelector('[data-slot="sidebar-inner"], [data-sidebar="sidebar"]').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
    const image = await browser.send("Page.captureScreenshot", { format: "png", clip: { ...box, scale: 1 } }) as { data: string };
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(image.data, "base64"));
    return `${name}.png`;
  };
  const width = (rem: number | null) => js(`(() => { const w = document.querySelector('[data-slot="sidebar-wrapper"]') ?? document.querySelector('.group\\\\/sidebar-wrapper'); w.style.setProperty('--sidebar-width', '${rem ?? 16}rem'); return true; })()`);
  const scheme = (dark: boolean) => browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });

  const shots: string[] = [];
  await step("labelsReadAtAGlance", async () => {
    const rows = await expectRows();
    const f = await folder();
    assert.ok(f.folderIcon, "the project lost its folder icon");
    assert.deepEqual([f.status, f.text], ["error", "Failed"], "the closed project says what its chats are doing");
    const p = await pet();
    assert.deepEqual([p.state, p.text], ["off", "Off"], "the desktop pet's state in words");
    return { rows, folder: f, pet: p };
  });

  await step("theTimeRuns", async () => {
    // Seconds tick each second, minutes each minute.
    const first = (await rowOf(ids.working))!.text;
    await until(async () => (await rowOf(ids.working))!.text !== first, "the working time to move on", 70);
    return { first, then: (await rowOf(ids.working))!.text, workingSince: (await summary(ids.working))?.workingSince, now: Date.now() };
  });

  await step("lightAndDarkAtTwoWidths", async () => {
    for (const dark of [false, true]) {
      await scheme(dark);
      for (const rem of [null, 12]) {
        await width(rem);
        await sleep(300);
        await expectRows();
        shots.push(await shoot(`sidebar-${dark ? "dark" : "light"}-${rem === null ? "default" : "narrow"}`));
      }
    }
    await scheme(false);
    await width(null);
    return shots;
  });

  await step("reducedMotion", async () => {
    const spin = () => js<string>(`getComputedStyle(document.querySelector('[data-sidebar="sidebar"] [data-status="running"] > span[aria-hidden]')).animationName`);
    const moving = await spin();
    await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    const reduced = await spin();
    await browser.send("Emulation.setEmulatedMedia", { features: [] });
    assert.equal(moving, "spin");
    assert.notEqual(reduced, "spin", "the spinner still turns with reduced motion");
    return { moving, reduced };
  });

  await step("noLayoutShiftWhenAStateFlips", async () => {
    const before = await rowOf(ids.approval);
    const pending = await call<Array<{ id: string; chat?: { id: string } }>>("approvals:pending", { key: KEY });
    const asked = pending.find((a) => a.chat?.id === ids.approval);
    assert.ok(asked, "no approval to answer");
    await call("approvals:decide", { key: KEY, id: asked.id, approved: true });
    // Needs you → (Working) → Done, unread.
    await until(async () => (await rowOf(ids.approval))?.status === "unseen", "the approved chat to say Done", 90);
    const after = await rowOf(ids.approval);
    assert.equal(after!.rowHeight, before!.rowHeight, "the row's height changed");
    assert.equal(after!.titleLeft, before!.titleLeft, "the title moved");
    shots.push(await shoot("sidebar-after-approval"));
    return { before: [before!.text, before!.rowHeight], after: [after!.text, after!.rowHeight] };
  });

  await step("openingItClearsDone", async () => {
    await browser.send("Page.navigate", { url: `${BASE}/chat/${ids.done}` });
    await until(async () => (await rowOf(ids.done))?.status === null, "Done to go once the chat is open", 30);
    await browser.send("Page.navigate", { url: `${BASE}/chat` });
    await until(async () => Boolean(await rowOf(ids.done)) && (await rowOf(ids.done))?.status === null, "the opened chat to stay quiet", 30);
    return (await summary(ids.done))?.unseen;
  });

  await step("detailsAndHeaderAgree", async () => {
    await browser.send("Page.navigate", { url: `${BASE}/chat/${ids.failed}` });
    await until(() => js<boolean>(`Boolean(document.querySelector('[data-status="error"]:not([data-sidebar="sidebar"] *)'))`), "the failed chat's header label", 30);
    return await js<string>(`document.querySelector('[data-status="error"]:not([data-sidebar="sidebar"] *)').innerText.trim()`);
  });

  await step("agentsPanelInWords", async () => {
    // Tasks started from the idle chat, one at a time: a failed one, a finished one, one working, one waiting its turn.
    const task = async (title: string, prompt: string, until_: string[]) => {
      const id = await call<string>("tasks:queue", { title, prompt, origin: ids.idle });
      await call("tasks:tick");
      await until(async () => until_.includes(app.rows("tasks").find((row) => row._id === id)?.status ?? ""), `${title} to be ${until_.join(" or ")}`, 120);
      return id;
    };
    await task("Agent that failed", "REJECT agent", ["failed"]);
    await task("Agent that finished", "hello from an agent", ["done"]);
    await task("Agent still working", "LINGER 900", ["running"]);
    await call<string>("tasks:queue", { title: "Agent waiting its turn", prompt: "hello later", origin: ids.idle });
    await browser.send("Page.navigate", { url: `${BASE}/chat/${ids.idle}` });
    await until(() => js<boolean>(`Boolean(document.querySelector('[data-chat-panel-toggle]'))`), "the chat panel's button", 30);
    await js(`document.querySelector('[data-chat-panel-toggle]').click(), true`);
    await until(() => js<boolean>(`Boolean(document.querySelector('[data-launcher-row="agents"]'))`), "the panel's launcher", 15);
    await js(`document.querySelector('[data-launcher-row="agents"]').click(), true`);
    await until(() => js<boolean>(`document.querySelectorAll('[data-surface="agents"] [data-agent-label]').length >= 4`), "the agents' labels", 30);
    const agents = await js<Array<{ title: string; status: string; label: string; icon: string | null; dot: boolean }>>(`[...document.querySelectorAll('[data-surface="agents"] [data-agent]')].map((row) => ({
      title: row.querySelector('.font-medium')?.innerText ?? '', status: row.getAttribute('data-agent-status'),
      label: row.querySelector('[data-agent-label]').innerText.trim(), icon: row.querySelector('[data-agent-label] svg')?.getAttribute('class')?.match(/lucide-[a-z-]+/g)?.at(-1) ?? (row.querySelector('[data-agent-label] .animate-spin, [data-agent-label] [class*="animate-spin"]') ? 'spinner' : null),
      dot: Boolean(row.querySelector('.rounded-full.size-2\\.5')),
    }))`);
    const by = (status: string) => agents.find((agent) => agent.status === status);
    assert.equal(by("failed")?.label, "Failed");
    assert.equal(by("failed")?.icon, "lucide-circle-alert");
    assert.equal(by("done")?.label, "Completed");
    assert.equal(by("done")?.icon, "lucide-circle-check");
    assert.match(by("running")?.label ?? "", /^Working|Running/);
    assert.equal(by("running")?.icon, "spinner");
    assert.equal(by("queued")?.icon, "spinner");
    assert.ok(agents.every((agent) => !agent.dot), "a bare badge dot is still on an avatar");
    await sleep(400);
    const box = await js<{ x: number; y: number; width: number; height: number }>(`(() => { const r = document.querySelector('[data-surface="agents"]').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: Math.min(r.height, 360) }; })()`);
    for (const dark of [false, true]) {
      await scheme(dark);
      await sleep(300);
      const image = await browser.send("Page.captureScreenshot", { format: "png", clip: { ...box, scale: 1 } }) as { data: string };
      writeFileSync(join(OUT, `agents-${dark ? "dark" : "light"}.png`), Buffer.from(image.data, "base64"));
    }
    await scheme(false);
    return agents;
  });

  notes.browserErrors = browser.errors;
} catch (error) {
  check("run", false, String(error instanceof Error ? error.stack ?? error.message : error).slice(0, 2000));
} finally {
  const passed = await app.finish();
  rmSync(world, { recursive: true, force: true });
  process.exit(passed ? 0 : 1);
}
