# The phone app's speed

A repeatable benchmark of `mobile/`. It runs the app's Expo web export in headless
Chrome against a throwaway production Perry (its own `PERRY_HOME`, a spare port)
with the real runner driving the fake Grok agent. No model is called. Every
request the phone makes goes through a proxy that counts it and the bytes it got
back, by backend function. Probes added to the page before the app loads count
React commits and renders per component (through the React DevTools hook, as
DevTools tells a render from a bail-out), animation frames, slow frames and long
tasks. Chrome's own counters give CPU time and, after a forced GC, the heap, DOM
nodes and listeners.

```bash
pnpm build
pnpm --dir mobile install
bun artifacts/perf-mobile/run.ts node_modules/.cache/perf-mobile          # the app, end to end (~15 min)
bun artifacts/perf-mobile/run.ts bundle node_modules/.cache/perf-mobile   # JS bundle per platform (expo export)
```

`PERRY_E2E_WEB=<dir>` reuses a web export (to measure another checkout's app
against this server), `PERRY_E2E_BROWSER` picks Chrome, `SOAK_MINUTES` (default 5)
sets the soak and `IDLE_SECONDS` (default 60) the idle and background windows.
The numbers are printed and written to `result.json` under `numbers`.

## What it measures

| Key | Scenario |
| --- | --- |
| `coldStart100`, `coldStart5000` | Three reloads, median: the first chat row on screen (`firstRowMs`), the live first page arrived (`liveListMs`), requests and script time before the first row. |
| `webBundleKB`, `bundle.json` | JS shipped, web from the export; iOS and Android Hermes bytecode from `bundle`. |
| `scroll100`, `scroll5000` | Scrolling the list to its end (100 chats), or to 1,000 of 5,000: time, `listChatsPage` requests, KB, renders. |
| `listPerEvent`, `listPerEvent5000` | Ten renames of one chat while the list is idle (first page only, then 1,000 chats loaded): renders, requests and KB per change event. |
| `idlePerMinute`, `backgroundPerMinute`, `foregroundCatchUp` | Requests while idle on the list, while hidden (Perry keeps changing), and on coming back. |
| `threadOpen`, `threadAllPages` | The 2,000-message chat: tap to first message, then scrolling up to its first message. |
| `streaming` | A 100,000-character reply (`FLOOD 100000 40` in the fake agent) into that chat with all of it loaded: requests and KB by function, live-reply renders a second, slow frames, long tasks, CPU. |
| `memoryAfterThread`, `memoryAfterStreaming`, `soak` | Heap, DOM nodes and listeners after GC; the soak goes in and out of chats with short replies and samples each minute. |

## What could go wrong, and the check for it

- The phone can't pair, or the page throws → `paired`, `noUncaughtPageErrors`.
- The long chat can't reach its first message → `threadReachesStart`.
- The streamed reply never lands whole → `streamedReplyArrived`.
- A number is only meaningful against the same machine: run before and after on
  one PC, with nothing else heavy running (the gate in the area brief).
