# The chat's tail: frames, long tasks, heap and renders (issue #618)

`run.ts` measures the worst of what a long chat costs the browser, not its average. It starts a throwaway Perry from the
production build (temp `PERRY_HOME`, a spare port, the real runner driving the fake Grok agent,
`../engine-acp/harness.ts`), seeds one chat of 2,000 messages with code blocks (TypeScript, Python, shell), tables and
lists, and drives it in headless Chrome with synthetic wheel and key events only:

1. `open`: the chat loaded, with its long tasks.
2. `scrollUp`: wheeled up to the top, "Load earlier messages" at each stop, until every page is in.
3. `top`: JS heap (after two forced collections), DOM nodes, listeners and message rows mounted, there.
4. `scrollDown`: wheeled back down to the end.
5. `end`: the same sample once the chat is following its end again.
6. `stream`: a 40,000-character Markdown reply (code and tables) streamed in 40-character chunks, the reader following.
   React commits and component renders per tick (a tick is one change to the live reply's words) and per chunk.

For each moving phase it reports the frame times (gaps between animation frames) at p50, p95, p99 and max, frames over
33 ms, long tasks (over 50 ms, `PerformanceObserver` `longtask`), and long animation frames with the scripts that made
them. Renders are counted through React's DevTools hook, so the production build needs no instrumentation.

```sh
pnpm build
PERRY_E2E_BROWSER=/usr/bin/google-chrome bun artifacts/t3-speed/run.ts /tmp/t3-speed --label after
bun artifacts/t3-speed/run.ts --compare before.json after.json     # a Markdown table
```

| Variable | Default | What |
| --- | --- | --- |
| `SPEED_MESSAGES` | 2000 | messages in the chat |
| `SPEED_REPLY_CHARS` | 40000 | characters of the streamed reply |
| `SPEED_CHUNK` | 40 | characters per chunk the fake agent sends (20 ms apart) |
| `SPEED_WHEEL_PX` | 1000 | pixels per wheel event |
| `SPEED_PROFILE` | (none) | `scrollUp`, `scrollDown` or `stream`: a CPU profile of that phase, functions by self time and the callers of the heaviest (names need `next build --no-mangling`) |
| `SPEED_SHOTS` | (none) | a folder for screenshots at the top, part way down, and at the end |
| `PERRY_E2E_BROWSER` | the Windows Chrome path | Chrome's executable; set it on Linux and macOS (`/usr/bin/google-chrome`, `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`) |

It also checks what a reader would see go wrong, and exits 1 if any fails: the scroll up reaches message 0 and loads
every page; the message at the top of the view never moves the wrong way while scrolling (a jump); back at the end
the chat follows it again ("Jump to latest" gone) with 150 rows or fewer mounted; the streamed reply is followed to
its end; no uncaught page errors.

## How it could fail

And what the script does about each.

1. Chrome is missing or opens no page: the harness throws.
2. The DevTools hook is installed after React loads, so nothing is counted: the probe goes in with
   `Page.addScriptToEvaluateOnNewDocument` before the chat is opened with a full load.
3. Headless Chrome produces no animation frames while idle, so frame gaps read as huge: frames are only sampled while
   something moves (wheel, stream), and p50 shows whether the page kept 60 Hz.
4. Wheel events land outside the transcript (the sidebar, the minimap rail): they are sent at the middle of the
   transcript, and the scroll position is read back after each.
5. "Load earlier messages" is clicked while a page is loading, counting a page twice: the loop waits for the loading line.
6. The reply streams before the page counts, or never starts: the stream waits for the live reply to show and to go.
7. The probe's own reads (the row at the top of the view) cost the page time: they are the same in every run, so
   compare runs of this script only, side by side on the same machine.
8. Other work on the machine moves the timings: counts (rows, nodes, renders) are exact; times are not, so before and
   after are run alternately, more than once.
9. A failure leaves the server, runner, Chrome or temp home behind: `finally` stops them and deletes the home.

## Results

See `results.md` (this branch against `qa`, same machine, runs alternated).
