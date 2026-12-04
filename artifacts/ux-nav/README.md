# Navigation and screens (UX agent C)

An on-demand check of the dashboard's sidebar, ⌘K palette, keyboard moves, prefetch, Undo and screen states, on a
throwaway production Perry with 5,000 seeded chats (`seed.ts`, written into a temporary `PERRY_HOME` before the
server starts). Headless Chrome, driven through Playwright over CDP. No runner, no model, no network beyond
localhost.

```bash
pnpm build
PERRY_E2E_BROWSER=/usr/bin/google-chrome bun artifacts/ux-nav/run.ts /tmp/ux-nav after
# the same script on a checkout of main, for the numbers to compare against:
bun artifacts/ux-nav/run.ts /tmp/ux-nav before --perf-only
```

It writes `<label>.json` (metrics, each check, browser errors) and `<label>-*.png`. Exit code 0 only when every
check passed. `UX_NAV_CHATS` changes the chat count.

## What it measures (both builds)

- **Sidebar cost per chat change.** A stand-in for React DevTools' global hook counts, on each commit, the fibers
  that rendered (new, or props or state changed) in the whole page and under `[data-sidebar=sidebar]`. A chat is
  renamed through the admin API seven times off screen (row 3,000) and seven times in view (row 5); the medians
  are reported, with Chrome's main-thread time (`Performance.getMetrics` ScriptDuration / TaskDuration).
- **Time to content** after a click, at 150 ms of added round trip (Chrome network emulation): cold (fresh page,
  JS `click()`, no pointer over the link), after a 300 ms hover (prefetch on intent), and going back to the
  screen 10 s later (stale-while-revalidate). "Content" is the address reached, no skeleton or loading status in
  the page, and some text.
- **Layout shift** per client-side navigation by a real click (`layout-shift` entries without recent input).

## What it checks (`--perf-only` skips these, since main doesn't have them)

- The palette by keyboard only: opens with Recent first and the key hints; "rotate" → Settings › Rotate key,
  scrolled to and marked; "pair" → Settings → Devices with a code started; `>` lists actions only, and New project
  makes one; Recent then holds where you went; Alt+↓ opens the next chat.
- E3: this Perry listens on loopback only, so no address answers and no QR is shown.
- Undo over confirm: a chat deleted from its menu leaves the list at once, Undo brings it back (and it is still on
  the server after the Undo window); ⌘Z / Ctrl+Z undoes too; left alone, it is deleted on the server; a project
  deleted, then Undo.
- Every screen loaded (they are empty in this Perry, so these are the empty states), loading (1.5 s round trip),
  failed (its main query answered 400, so the page's error boundary with Try again), and each Settings
  section; Settings search finds "quiet" → Notifications by Enter.
- Offline, last since it stops the server: the screen keeps what it had, the banner says so, and a link clicked
  meanwhile leaves the page where it is (no browser offline page).

## Ways it could fail, written before the code

- The seed races the server: seeding happens before `next start` opens the SQLite file, in its own process.
- Render counts that count fibers React never visited: a fiber with no alternate counts only the first time seen.
- The prefetch measurement measuring the route's code instead of its data: both cold and hover runs wait 2 s on
  the page first, so Next has prefetched the route either way.
- Stale-while-revalidate hiding the cold number: each cold and hover run starts from a full reload (a new client).
- The 5 s idle cache of main hiding the 10 s "go back" number: the wait is 10 s, longer than main's 5 s.
- Toasts or dialogs left open steering later steps: each palette step ends with Enter or Escape.
