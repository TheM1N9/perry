# Render and memory census

A repeatable measurement of what the dashboard's chat costs the browser: React commits and component renders per
streamed tick, and heap, DOM nodes and listeners over a soak of opened chats. It is project tooling for any change that
touches the chat screen, live queries or markdown (issue #618), not a pass/fail test: it prints numbers, and the PR
quotes them before and after.

```sh
pnpm build
PERRY_E2E_BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  bun artifacts/render-census/run.ts /tmp/render-census --label before
# change the code, pnpm build again
bun artifacts/render-census/run.ts /tmp/render-census --label after
bun artifacts/render-census/run.ts --compare /tmp/render-census/before.json /tmp/render-census/after.json
```

Everything runs on a throwaway `PERRY_HOME` and a spare port (`artifacts/engine-acp/harness.ts`), with the real runner
driving the fake Grok agent. Nothing touches your own Perry. The output folder gets `<label>.json` (nothing else), and the
throwaway home and Chrome profile are deleted when it ends.

| Flag or variable | Default | What |
| --- | --- | --- |
| `--label` | `run` | name of the JSON file |
| `CENSUS_MESSAGES` | 600 | messages in the long chat |
| `CENSUS_REPLY_CHARS` | 40000 | characters of the streamed reply (2,000 a second); keep it long, as the start and end of a reply re-render every row once and a short reply makes that look like the per-tick cost |
| `CENSUS_CHATS` | 30 | small chats opened in the soak |
| `CENSUS_LAPS` | 3 | laps of the soak (every chat opened once per lap) |
| `PERRY_E2E_BROWSER` | (none) | Chrome's executable |

## What it measures

1. `load`: the long chat opened and every earlier page loaded: message rows mounted, DOM nodes, JS heap after a forced
   GC, and the commits and component renders it took.
2. `stream`: a long reply streamed in while the reader follows the end. A tick is one batch of changes to the live
   reply's words. Per tick: commits, component renders, message-row renders (any component whose props hold a `message`
   record, so a row that is re-rendered by a tick it has no part in shows), plus long animation frames and the main
   thread's script time per tick.
3. `soak`: each small chat opened from the sidebar, `CENSUS_LAPS` times over, then the long chat again. After each lap:
   forced GC, JS heap, DOM nodes and JS event listeners. The slope over the laps after the first is the growth per lap.

Commits are counted through React's DevTools hook (installed before the page loads), so the production build needs no
instrumentation. With `CENSUS_NAMES=1` it also prints the components that rendered most per tick; names are readable only in a build that keeps them (`node node_modules/next/dist/bin/next build --no-mangling`). Counting renders walks the fibers of each commit, which costs main-thread time: compare script time only
between runs of the same script.

## How it could fail

Written before the script.

1. Chrome is not found, or opens no page (`PERRY_E2E_BROWSER` unset): the harness throws and the run stops.
2. React never calls the hook, because it was installed after React loaded: the run checks the page counted commits
   while it loaded, and throws if it counted none.
3. `subtreeFlags` does not carry `PerformedWork` in the production build, so renders read as zero: the same check, on
   renders.
4. The reply streams before the page is watching, or never starts: the stream waits for the live reply to show, with a
   timeout, and throws.
5. Ticks are counted from the live words' text, so a reply swapped for the saved message mid-stream undercounts: the
   fake agent's chunk size keeps the reveal under the saved message's handover, as `artifacts/ux-chat` does.
6. "Load earlier messages" is clicked while a page is loading, counting one page twice: each click waits for the loading
   line to go and for more rows (or the button to go).
7. A forced GC runs while the page is mid-commit: it is run after a pause with nothing streaming, twice.
8. The first lap pays for lazily loaded code, so growth looks like a leak: the slope is taken over the laps after the first.
9. The throwaway home, Chrome profile, server or runner stays behind after a failure: `finally` closes the browser and
   `finish()` stops both and removes the home.
10. A run on a machine busy with other work moves the timings: counts (commits, renders, nodes) are exact; times and
    heap are not, so the PR reports counts as the headline and times only from runs side by side.
