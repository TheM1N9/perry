# Back and forward in the desktop app

The desktop app has Back and Forward as T3 Code's app does: two arrow buttons beside the name in the sidebar's header
(`components/dashboard/history-buttons.tsx`), shown only in the app, and keys and mouse buttons in every window of
the app that shows Perry's pages (`pet/desktop/preload.cjs`, `historyGestures` in `pet/desktop/window.js`):

| | macOS | Windows and Linux |
|---|---|---|
| Keys | ⌘[ and ⌘], ⌘← and ⌘→ | Alt+← and Alt+→ |
| Mouse | side buttons, a swipe (`swipe`) | side buttons (also `app-command`) |

Where it can go is the page's own history (the Navigation API): only Perry's pages, never the app's screen or the
blank page the app loads before the dashboard.

Two checks:

```bash
# Every system, in CI (.github/workflows/ci.yml, desktop-history): the real preload and mouse wiring, in a real
# Electron window, over a page that moves with history.pushState as the dashboard's router does.
pnpm install --dir pet --frozen-lockfile && pnpm --dir pet exec node node_modules/electron/install.js
pnpm --dir pet exec electron ../artifacts/desktop-history/platform.mjs /tmp/perry-history   # xvfb-run on Linux

# Linux: the real desktop app against a throwaway Perry (production build), with real X keys and mouse buttons.
pnpm build
bun artifacts/desktop-history/run.ts /tmp/perry-history-app   # needs what ../desktop-app/README.md lists
```

`platform.mjs` writes `platform-<system>.json`; `run.ts` writes `result.json` and `title-bar.png` (the title bar
with Back on and Forward off; the one here is from it), and `title-bar-mac.png`. Both exit 1 when a check fails.

## How it could fail

6, 7 and 11 were found by running the checks, the rest listed before. `P` is checked by `platform.mjs` on macOS, Windows and Linux, `A` by `run.ts` in the app.

1. Back is on in a window that has just opened, and goes to the app's own screen or a blank page, which the window's
   history holds before the dashboard. (P `nothingBehindTheFirstPage`, A `buttonsInTheTitleBarDisabledAtFirst`)
2. The router's moves (pushState) are not seen: the buttons stay off, or don't follow. (P `routerStepsAreHistory`,
   A `routerStepsMoveTheButtons`)
3. A button click goes nowhere, or two steps, or leaves the other button wrong. (A `backButtonClick`, `forwardButtonClick`)
4. A system's keys do nothing, or another system's do something (⌥← is a word back on a Mac; Ctrl+[ is nothing).
   (P `key …`, `notAKey …`, A `altLeftAndRight`)
5. The arrows go back while typing in a field, where they move the caret. (P `arrowsLeftToAField`, A the same)
6. A mouse side button goes two steps: Chromium hears it in the page and the system sends `app-command` too.
   (P `sideButton…`, `onePressOneStep`, A `mouseSideButtonsOneStepEach`, real X buttons 8 and 9)
7. Chromium's own step for a side button goes past the dashboard's first page, to the blank page or the app's screen.
   (P `sideButtonStopsAtTheFirstPage`, A `stopsAtTheFirstPage`)
8. `swipe` (macOS) or `app-command` (Windows, Linux) is not heard, or goes the wrong way. (P)
9. A reload forgets where the page was, or the buttons come back wrong. (P `reloadKeepsBoth`, A `reloadKeepsThem`)
10. After Perry restarts, the buttons are wrong or Back leaves the dashboard. A page that stayed up keeps its history;
    one loaded again starts with none. (A `afterTheDashboardRestarts`)
11. A window the dashboard opens has none of it: Electron does not give it the app's preload by itself.
    (P `childMarked`, `childBackKey`, `childForwardGesture`, A `aWindowItOpens`)
12. The window's listeners pile up (the app stays open for days). (A `oneListenerEachPerWindow`; they are the
    window's own and go with it)
13. On a Mac the buttons sit under the traffic lights, off their line, or push the name out. (A
    `fitsBesideTheTrafficLights`: the Mac's layout, drawn on Linux)

Not checked: a real trackpad swipe or Mac mouse (macOS sends `swipe` only with "Swipe between pages" set to three
fingers; `platform.mjs` raises the event), and a real side button on Windows (the CI runner has no mouse; the page's
own button press and `app-command` are each checked there).
