# Desktop app and dashboard performance

`run.ts` measures the Electron desktop app (`pet/` with `--desktop`) and the
dashboard it shows, on a fresh Perry from the production build with the real
runner (the engine is the fake agent, `../engine-acp/fake-agent.ts`). It reuses
`../desktop-app/room.ts` (Xvfb, a private D-Bus and notification daemon) and
never touches your display, `~/.perry` or `.env.local` (it refuses a checkout
that has one, and writes a throwaway one while it runs).

```bash
pnpm build
PERRY_E2E_XVFB=/path/to/Xvfb bun artifacts/perf-desktop/run.ts /tmp/perf-desktop
```

It prints each number as it goes and writes them all to `<outDir>/result.json`.

| Variable | Default | What |
| --- | --- | --- |
| `PERF_CHATS` | 5000 | chats in the list for the largest sidebar round (rounds at 1, 100 and this) |
| `PERF_MESSAGES` | 2000 | messages in the long chat |
| `PERF_REPLY_CHARS` | 100000 | length of the streamed reply |
| `PERF_IDLE_S` | 60 | seconds of each idle sample |
| `PERF_STARTS` | 3 | app starts timed (the first cold) |
| `PERF_SOAK_MIN` | 0 | minutes of a long-open run (60 for the hour), with a rename and a message every 30 s |

## What it measures

- `startup`: from spawning Electron to the main process up, the app ready,
  the window shown, the dashboard requested, first paint, and usable (signed
  in, the chat list drawn). Median of `PERF_STARTS`.
- `memoryWindowOpen`, `memoryWindowClosed`, `memoryPetOn`: RSS and PSS of every
  Electron process (main, GPU, network and other utilities, and each renderer
  named by the window it draws: dashboard, pet, the pet's drop circle). PSS is
  the honest sum, as Electron's processes share pages.
- `idleWindowOpen`, `idleWindowClosed`, `idlePetOn`: CPU % and wakeups per
  minute (context switches over all threads, from `/proc`) per process; the
  main process's JS callbacks per minute by kind (a timer by its interval,
  through `async_hooks`); its active handles (`StatWatcher`s are
  `fs.watchFile` pollers, which wake libuv without running any JS); and the
  dashboard page's timers, frames and main-thread time per minute.
- `javascript`: script bytes each route loads cold (cache disabled), sent and
  decoded, and how many files every route shares.
- `sidebar`: at 1, 100 and `PERF_CHATS` chats, the time to the first row, the
  `dashboard:listChats` answer (ms, KB), and for one rename of a chat the
  latency to the row changing, the page's main-thread and script time, the
  bytes it received, and the app main process's CPU (its tray refetches the
  list too).
- `thread`: the long chat opened, every page of it loaded with "Load earlier
  messages", the DOM and JS heap with all of it shown, and the cost of one new
  message at that length.
- `streaming`: a `PERF_REPLY_CHARS` reply streamed into the long chat by the
  fake agent through the real runner (`SAY`, one line per chunk): first token,
  total time, the page's main-thread time and share of the stream, long tasks,
  the bytes received by backend function, and the app main process's CPU.
- `soak`: memory, JS heap, DOM nodes and event listeners each minute.

## How it could fail

Written before the harness.

1. Xvfb, dbus-daemon or the notification daemon does not start (room.ts throws).
2. The fake Grok never shows as signed in, so no reply can stream.
3. The window never becomes usable (a locked screen, a blank page): `startup` throws.
4. The DevTools page target is the pet's or the drop circle's, not the dashboard's.
5. The renderer of a window is counted as a generic renderer: windows are
   matched by `webContents.getOSProcessId()`.
6. The idle sample counts the benchmark's own probing: nothing is asked of the
   app during it except reading `/proc`.
7. A route redirects (`/apps` to `/apps/connectors`): `navigate` waits on the path asked for.
8. Cache left on makes every route after the first look free: cache is disabled for `javascript` only.
9. The rename never shows because the chat is past the first 25: the chat
   renamed is the newest-active one.
10. "Load earlier messages" is clicked while a page is still loading, counting
    one page twice: each round waits for more messages and no loading line.
11. The reply's last line is never matched: the check waits for the last 40
    characters' final line and no streaming element.
12. A failure leaves `.env.local`, Electron or Perry behind: the `finally`
    removes the file it wrote, kills the app, and `finish()` stops Perry and
    deletes its home.
