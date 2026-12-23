# Browser host and native window

Perry uses Chromium through the Chrome DevTools Protocol (CDP). The dashboard
streams that same tab; it does not load the website in an iframe. New chats
default to the persistent Personal profile under
`PERRY_HOME/browser/profiles/personal`. Named profiles and private chat profiles
are also available. Legacy chat profiles remain private under
`PERRY_HOME/browser/chats/<chat hash>`; simultaneous chats cannot open the same
profile directory.

## What the T3 inspection established

The installed T3 Code Nightly desktop bundle was inspected locally at
`resources/app.asar/apps/desktop/dist-electron/main.cjs` on 24 November 2026.
Its `DesktopBrowserHost` drives Electron guest `webContents` through a CDP relay.
The `will-attach-webview` handler checks browser partitions, enables sandboxing
and disables Node integration. The user and agent operate the same guest page.

The host also manages focus and painting while a guest is captured, serializes
screenshots, drops detached sessions, and releases capture holds when work ends.
These lifecycle details matter as much as the browser toolbar.

Perry's Next.js dashboard cannot host Electron's native `<webview>`. The native
path implemented here opens regular Chromium in its own desktop window and
keeps the existing CDP host, profile isolation, agent tools and dashboard stream.
It is a separate window, not an embedded Electron view. Codex's proprietary
desktop implementation was not available for inspection; this change does not
claim to copy its internals.

## Launching

`server/browser-runtime.ts` prefers `PERRY_BROWSER_PATH`, then an installed
Chrome, Edge or Chromium. Chrome for Testing remains the fallback download when
no installed engine is found. Only the executable is reused; launch always
supplies a Perry-managed profile, never the owner's personal browser directory.

Perry's browser runs without a window by default, for the agent and for the
dashboard alike; the browser panel shows it. A local owner can choose **Open in
a desktop window** from the panel's menu when opening a closed browser; remote
dashboard requests cannot. That choice lasts until the browser closes.
`PERRY_BROWSER_HEADED=1` makes the desktop window the default. Changing modes
requires closing the current browser first.

Without a window, Chrome calls itself `HeadlessChrome` in its user agent and
reports an 800×600 screen, and Google answers a search from it with its
"unusual traffic" page. Launch therefore passes `--user-agent` with the user
agent the same Chrome has with a window, and `--screen-info={1920x1080}`. The
flag covers every request, including new tabs, popups, service worker scripts
and requests the browser makes itself, but it blanks the detailed client hints
(full version list, architecture, bitness). The browser connection therefore
auto-attaches to every tab, popup, frame and worker, paused before it runs, and
restores them with `Network.setUserAgentOverride`.

Chrome reports its user agent and client hints only once running, so they are
saved in `PERRY_HOME/browser/user-agent.json` with the browser executable and version. The
first start ever runs Chrome twice (once to learn them). After a browser update,
the first start runs it three times: the saved version no longer matches, so it
starts once without them, learns, and starts again. A browser that does not
report client hints gets the user agent alone.

When a running reply first uses the browser tool (its run lists `browser` in
`toolCalls`), the chat panel shows its Browser tab, once per reply and without
taking focus from the composer. It does so only where the panel docks beside
the chat, not as a phone's sheet or a narrow window's floating panel. Closing it
keeps it closed until the next reply that browses. With
`PERRY_BROWSER_HEADED=1` the menu offers **Open in panel only** instead.

Launch chooses an available loopback port before starting Chromium and passes
that actual port to `--remote-debugging-port`. Native mode uses Chromium's real
user agent and browser environment. It does not inject user-agent or WebDriver
property overrides.

Native windows retain their natural viewport size. Perry-owned agent browsers
close after ten idle minutes; a window taken over by the owner stays open.
The dashboard follows native tab selection and pauses automation when the owner
selects another native tab. Use **Pause & take over** before interacting with
the current native page while Perry is running. Closing the panel never resumes
automation. Closed tab connections are removed rather than retained indefinitely.

## Dashboard transport and input

### Optional running Chrome connection

Local owners can choose **Use running Chrome** in Browser connections. Chrome
144 or newer must expose its native remote-debugging bridge; Chrome controls its
own connection consent. Perry creates an inactive tab, starts paused/private,
and exposes only that chat's created tabs and their popups. It does not import
the profile or attach to unrelated tabs. Native target discovery receives browser
tab metadata, which is filtered to the chat's owned targets before returning it.
The local-only authorization gate
rejects remote connection requests.

This mode uses Chrome's existing signed-in sessions. Downloads stay in Chrome's
normal Downloads destination and are not advertised as registered in Perry's
Files. Disconnect removes Perry's attached sessions, capture, focus overrides and
visibility hooks while leaving Chrome and its tabs open. Full Access retains
the existing automatic Perry browser-session approval behavior.

An explicit Chrome connection remains selected between turns until disconnect,
native browser closure or the last owned tab closing. The owned-browser idle
timer does not switch it to another profile. A server restart drops this native
connection; reconnecting creates a fresh paused session.

Agent input and dashboard capture share bounded per-tab focus holds, so ending
one does not disable the other. They use native focus emulation without moving
the owner's foreground window. The last release removes the override; failure
disconnects the client before another action can reuse it.

### Capture and owner input

- One CDP screencast per chat is shared by its viewers. Frames remain ephemeral
  and owner-only, with identity checks and bounded backpressure. Capture focus
  is enabled while streaming and released on stop.
- New frames update the image directly. They do not rerender the entire browser
  panel. Unchanged state messages also retain the previous React state.
- Pointer, wheel, text, keyboard and navigation requests share one owner queue.
  High-frequency pointer moves and wheel deltas coalesce while a request is in
  flight. Animation frames are scheduled only when input is pending.
- The viewer supports hover, press/release, drag selection, double/triple clicks,
  right clicks, two-axis scrolling, paste, composed text and keyboard shortcuts.
- The viewer has real history, forward/back, stop/reload, and panel/desktop/phone
  viewport choices. Owner navigation no longer waits for an agent snapshot that
  would invalidate input after the page appeared ready.
- The last viewer's disconnect, resize, tab selection and resume release pressed
  owner mouse buttons. Commands on closed sockets reject immediately instead
  of waiting for the CDP timeout.

## Verification and limits

The 29 November readiness, frame, running-Chrome and rebuilt dashboard acceptance
is recorded in [verification-browser-usability.md](verification-browser-usability.md).
The earlier viewer/input acceptance below remains separate evidence.

A disposable E2E fixture exercised the real BrowserPanel, authenticated Next.js
routes, CDP host and installed Chrome 158 on Windows. The final run recorded
20 passing entries: 18 journeys and two observations. It covered navigation,
Unicode/composed text, shortcuts, hover, double/right click, native range dragging,
two-axis scrolling, stale input rejection after resize, history, takeover,
remount, disconnect during dragging, 375px dark layout, native window sizing,
native tab selection/closure, native browser environment, public Google sign-in,
and wrong-key/cross-origin rejection. Desktop and narrow screenshots were
inspected. The fixture did not enter credentials or complete account sign-in.

The native browser reported its normal Chrome user agent and
`navigator.webdriver === false`. Google's public sign-in identifier field
rendered. That is evidence for the launch path, not a promise that every website,
bot check, account policy or OAuth flow will accept it. macOS and Linux native
windows have not been exercised by this run. The panel remains a streamed viewer;
use the desktop window for the full native browser experience, including native
clipboard and browser context menus.

To repeat acceptance manually, open a new local chat, open its browser, navigate
to a test form, type and paste, select text by dragging, scroll a nested container
in both directions, change viewports, go back/forward, and close/reopen the panel
during a drag. Then select and close tabs in the desktop window and confirm the
dashboard follows. Check public Google sign-in without entering credentials.
Run `pnpm run typecheck` and `pnpm run build` after source changes.
