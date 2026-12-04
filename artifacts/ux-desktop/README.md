# Desktop app: idle cost, cold start, window state, notifications, screens

`run.ts` checks the desktop app (`pet/` with `--desktop`) end to end, on a fresh
production Perry with the real runner and the fake engine
(`../engine-acp/fake-agent.ts`), in the desktop room of `../desktop-app/room.ts`
(Xvfb, a private D-Bus and a stand-in notification daemon). Speed is measured
**before and after on the same machine and build**: "before" is `pet/` as it is
at `UX_BEFORE_REF` (default `origin/main`), unpacked to a temporary folder and
run against the same Perry; "after" is this checkout's `pet/`.

```bash
pnpm build
PERRY_E2E_XVFB=/path/to/Xvfb bun artifacts/ux-desktop/run.ts /tmp/ux-desktop
```

It refuses a checkout with a `.env.local` (it writes a throwaway one while it
runs), and never touches your display, `~/.perry` or the owner's Perry.

| Variable | Default | What |
| --- | --- | --- |
| `UX_IDLE_S` | 600 | seconds of the tray-only idle sample, each version |
| `UX_OPEN_IDLE_S` | 120 | seconds of the window-open idle sample, each version |
| `UX_STARTS` | 3 | timed starts of each version, alternating |
| `UX_CHATS` | 300 | chats in the list |
| `UX_BEFORE_REF` | origin/main | the git ref "before" is |

## What it writes

`<outDir>/result.json` holds every number and check, and these screenshots:

- `cold-start-skeleton.png`: what the window shows while Perry is looked for.
- `restored-window.png`: the window reopened where and on the page it was left.
- `screen-*.png`: every screen the window shows instead of the dashboard
  (loading, not running, not running and can't start, unreachable, starting,
  updating, a different Perry, pairing with a wrong code).

## The checks

- `idle`: the main process's and all processes' CPU and wakeups (context
  switches from `/proc`), the main process's callbacks per minute by kind
  (`async_hooks`; a timer by its interval) and its active handles
  (`StatWatcher` is an `fs.watchFile` poller). Tray only for `UX_IDLE_S`, then
  the window open. Passes when the main process wakes less than half as often,
  with no file poller and no 250 ms or 3 s timer.
- `coldStart`: spawn to the window visible, and to the dashboard usable (signed
  in, the sidebar drawn). Median of `UX_STARTS`. The window's showing is seen
  from outside the app: `first-window.py` polls the X server every 2 ms for a
  new viewable window at least the main window's smallest size, so the time
  does not wait on the harness's own polling. Perry is up, so both versions
  load the dashboard at once and should match: passes when neither time is
  slower by more than a tenth (or 50 ms), and the window opens on the
  skeleton, never blank.
- `windowState`: bounds set and Ctrl+3 (To-dos) pressed, the app quit and
  started again: the same bounds and page.
- `notifications`: one approval gives one notification while other chats
  change; a command's approval has no Approve button (its text isn't in it);
  a message's, whose words are the notification's whole text, offers one, with
  what approving does, and pressed twice it approves once and ends on one
  quiet "Approved"; one finished reply, one notification. Only a message or a
  contact whose title fits gets Approve: a tool's, a permission's or a file's
  scope is in its detail, which a notification can't show. Approve is pressed as the
  daemon's button; a daemon that shows no buttons gets it through the
  notification's own `action` event instead (`approvePressedThrough` says
  which). The fake engine's every
  permission reaches Perry as a command (`runner/engines/acp.ts`), so the
  REMEMBER approval is relabelled as a message to send while the app is
  paused (`SIGSTOP`), and the app first hears of it as that.
- `e48`: the window focused with recent input counts as at the desk (no
  notification); focused but a minute idle does not (notified).
- `menu`, `tray`: the app's menu has Settings, New Chat, Close Window and the
  places on Cmd/Ctrl+1–6; the tray lists the most used first, with no empty group (two lines in a row).
- `chatListBytesPerChange`: what one chat change costs the pet and the tray to
  read again: the whole list before, the newest page after.
- `screen:*`: each screen has at most one main button and no system words.

## How it could fail

Written before the check.

1. Xvfb, dbus-daemon or the notification daemon does not start (room.ts throws).
2. The "before" tree does not run: `git archive` of `pet/` lacks
   `node_modules` (linked to this checkout's) or `.env.local` (written beside it).
3. The first start of a version remakes its window for the title bar
   (`ownFrame`), which would count in its cold start: each version starts once
   before timing.
4. The idle sample counts the check's own probing: nothing is asked of the app
   while it sleeps except reading `/proc`.
5. The window never becomes usable (signed out, a blank page): `usable` throws.
6. A notification shows twice because the daemon replaced one (same id): only
   "shown" events with that title after the mark are counted, and a replaced
   one keeps its id.
7. The Approve button's key is not where expected: keys and labels alternate in
   Notify's `actions`, so the key is the entry before the "Approve" label. Where
   a daemon shows no buttons, the check would wait forever for one: it checks
   the notification offers Approve, and then presses it through its event.
8. Xvfb has no idle counter, so `atDesk` never turns false: the E48 check waits
   at most 100 s and fails rather than passing silently.
9. The observer counts the wrong window: only windows that were not there when
   it started and are at least 480×400 (the main window's smallest size; the
   pet's is 404 wide) count, and a window that never shows fails the run.
10. A failure leaves `.env.local`, Electron or Perry behind: the `finally`
   removes the file, kills the apps, deletes the "before" tree, and `finish()`
   stops Perry and deletes its home.
