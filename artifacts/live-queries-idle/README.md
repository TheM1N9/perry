# Live queries: hidden tabs, dead change streams, kept identities

`run.ts` starts a production Perry (`pnpm build` first) on a temp `PERRY_HOME`, seeds twenty chats (one with 30
messages), and opens the dashboard in headless Chrome through a small proxy that can stall the change stream: its
bytes stop and its socket stays open, as a laptop that slept or a dropped Wi-Fi leaves it. No runner or model is used.

```sh
pnpm build
PERRY_E2E_BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  pnpm dlx node@22 --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs \
  artifacts/live-queries-idle/run.ts <outDir> [--quick]
```

`--quick` skips the two stalls (about a minute and a half instead of two and a half). `PERRY_E2E_PLAYWRIGHT` points at
a Playwright `index.mjs`, as for `artifacts/page-recovery`. Results are `<outDir>/result.json`.

## Ways it could fail (written before the run)

- A hidden tab still asks Perry for every query a write touches (the cost this removes), or asks nothing but never
  catches up when shown: the open chat or the sidebar stays on what it had.
- A hidden tab stops asking for the pet's request to open a page, which only a hidden tab may be left to claim.
- A write made by the page itself while hidden settles before its queries show it (an optimistic value springs back).
- A stalled stream is never noticed (the page stays stale for good), or a healthy stream is cut every 35 s because
  keep-alives are not counted, or a hidden tab's held-back timers cut a stream that is fine.
- A stream that went quiet while the tab was in the background is only noticed 35 s after the tab is shown.
- Kept identities: a changed row keeps its old object (the screen shows stale data), or reuse costs more renders
  than before.
- Stepped animations still paint every frame.
- The harness leaks Chrome, the proxy's sockets or the temp home.

## Results

Same machine, same script, `main` at 758ca21d against this branch, both production builds:

| | main | this branch |
| --- | ---: | ---: |
| Backend calls from a hidden chat tab during 10 rounds of writes (30 writes) | 130 | 0 |
| Shown again: time until the tab shows the last write | at once (it never fell behind) | 296 ms (14 calls) |
| Stream stalled with its socket open: time until the page opens a new one | never (60 s cap) | 36.7 s (34.8 s in an earlier run) |
| Stream quiet 22 s, then the tab is shown: time until a new one opens | never (20 s cap) | 5 ms |
| Renders after renaming another chat (total / sidebar chat rows) | 58 / 1 | 58 / 1 |
| Renders after pinning the open chat (total / message rows) | 217 / 0 | 217 / 0 |
| Renders after a new message in the open chat (total / message rows) | 323 / 2 | 323 / 2 |

The chat page's renders do not change: the sidebar (`components/dashboard/chat-list.ts`) and the transcript
(`useStableRecords`) already keep their rows' identities by hand. Structural sharing in the client now does the same
for every other query, which no screen measured here relies on yet.

Paints over 4 s for one indicator alone on an idle page (branch build; the old timing forced inline, and `main`'s own
shimmer measured 723):

| | smooth (before) | stepped (after) |
| --- | ---: | ---: |
| Shimmer ("Thinking", a chat being named) | 720 | 542 |
| Working ring | 40 | 0 |
| Pulse | 20 | 22 |

Headless Chrome presents a frame every vsync whatever changed, so frames presented, which is what stepping the
compositor-only ring and pulse saves on a real display, cannot be counted here. Headless Chrome also keeps a tab in the
background visible, so the hidden tab is told it is hidden the way a browser tells it (`visibilityState` and a
`visibilitychange` event); the run records which way it used in `notes.hiddenHow`.
