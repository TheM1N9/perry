# slim-dashboard

What Perry's dashboard process (`next-server`, which also runs the backend) holds and spends, read from `/proc` on
Linux (issue #401). It is project tooling, not a pass/fail test: it prints numbers, and a PR quotes them before and
after.

```sh
pnpm build
bun artifacts/slim-dashboard/run.ts before        # results/before.json
# change the code, pnpm build again
bun artifacts/slim-dashboard/run.ts after         # results/after.json
bun artifacts/slim-dashboard/run.ts --compare before after   # a markdown table
```

One run takes about 13 minutes. Everything runs on a throwaway `PERRY_HOME` and a spare port (`artifacts/engine-acp/harness.ts`),
with the real runner driving the fake Grok agent, and the production dashboard in headless Chrome (Playwright's
Chromium in `~/.cache/ms-playwright`, or `PERRY_E2E_BROWSER`). Nothing touches your own Perry. The sentence model is
left out: `embed-stub.mjs` stands in for `server/embed-worker.mjs` with the same messages (hashed-word vectors), so
search by meaning still runs through the server's vector index and nothing is downloaded.

The server is started as `perry run` starts it: `node <dashboard flags> next start`, with the flags and environment
`perry run` gives it (`scripts/lib.ts`), and without the owner's own services and model keys (`CONVEX*`, `TELEGRAM*`,
`*_API_KEY`, `*_TOKEN` are blanked). Each result names the build it measured (`buildId`) and whether the checkout had
uncommitted changes.

## What it measures

1. **Start, cold**: a new home (nothing in Node's compile cache). Milliseconds from spawn to the first HTTP answer, to the
   first `200` for `/`, and to `[perry] backend ready`.
2. **Data**: 20 chats of 80 messages (code blocks and tables), 400 Brain lines (embedded by the stand-in), and 300 files
   in the Library's folder.
3. **Load**, next-server read every 100 ms: the dashboard opened, the 20 chats opened one after another from the running
   page, a Brain search typed plus a search by meaning (`memories:recall`), the Library opened and searched, then 300
   `dashboard:getChatMessages` calls one after another (their latency p50/p99/max). RSS and RssAnon p50/p99/max, VmHWM
   (peak RSS since start), and the CPU-seconds the server spent.
4. **Idle**, read once a second for `SLIM_IDLE_SECONDS` (600): the dashboard left open on `/chat`, as it is for days.
   RSS, RssAnon and CPU % p50/p99/max; the same from a minute in (`settledRssMB`; the first minute still holds what the
   load left, until V8's memory reducer returns it), total CPU-seconds, each second's RSS (`series`), V8's heap at the end
   (`installation:memory`), `smaps_rollup`, the native libraries mapped, and the RSS of the whole process tree.
5. **Start, warm**: the server stopped and started again on the same home, as after a restart.

| Variable | Default | What |
| --- | --- | --- |
| `SLIM_IDLE_SECONDS` | 600 | length of the idle window |
| `SLIM_NODE` | `node` | the Node that runs the dashboard |
| `SLIM_NODE_ARGS` | (none) | extra Node flags for the server, to try a variant |
| `SLIM_SERVER_<NAME>` | (none) | `<NAME>` set in the server's environment alone, to try a variant (`SLIM_SERVER_MALLOC_ARENA_MAX=2`) |

## How it could fail

Written before the script.

1. No production build: it stops at once and says to run `pnpm build`.
2. `next start` hands the server to a child process, so `/proc/<pid>` is the CLI and not the server: the start line prints
   the process's name, which must be `next-server`.
3. The server exits or never answers: the start loop throws with the server's last log after three minutes.
4. A page never shows what the load waits for (a chat's rows, Brain's search box, the Library's files): each wait times
   out after a minute and the run fails rather than measuring a page that did not load.
5. The stand-in model is not used and the real one downloads: search by meaning would take minutes and the tree's RSS
   would jump by a GB; the stand-in is set through `PERRY_EMBED_WORKER`, which `convex/lib/embed.ts` reads.
6. The sampler drifts under load (a slow `/proc` read): samples carry their own timestamps, and CPU % is per measured
   interval, not per nominal second.
7. Other work on the machine: memory is the process's own and barely moves with it, but CPU % and start times do. The
   result records the load average; compare runs made back to back, and repeat a run whose load average differs.
8. A crash leaves processes behind: the server, runner and Chrome are stopped and the home deleted in `finally`.

## Measuring a build from before `DASHBOARD_ENV`

The harness starts the server with `scripts/lib.ts`'s `DASHBOARD_ENV`, so a build from before it would get
`MALLOC_ARENA_MAX=2` too. Give such a run glibc's own default instead, eight arenas per core on 64-bit:

```sh
SLIM_SERVER_MALLOC_ARENA_MAX=$((8*$(nproc))) bun artifacts/slim-dashboard/run.ts before
```

## Attempt log (issue #401, December 2026)

`results/screen/`: one run each with a 180 s idle on Node 22.23, the `qa` build, back to back (`s-*` first, then `c-*`, which
also read the load's CPU and the API calls' latency). MB of next-server's RSS.

| Variant | Idle p50 | Idle p99 | Peak (VmHWM) | Load CPU-s | API p50 / p99 ms | Verdict |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| control (s / c) | 200 / 209 | 299 / 313 | 298 / 312 | – / 3.59 | – / 2.1 / 7.0 | |
| `MALLOC_ARENA_MAX=2` | 184 | 279 | 278 | – | – | **kept** (`DASHBOARD_ENV`) |
| `--max-semi-space-size=4` (s / c) | 185 / 210 | 204 / 290 | 204 / 290 | – / 4.32 | 3.5 / 19.7 | rejected: did not repeat, more scavenges |
| `--optimize-for-size` | 190 | 191 | 193 | 6.46 | 3.8 / 22.2 | rejected: +80% CPU under load |
| `--optimize-for-size` + 2 arenas | 163 | 165 | 166 | 5.00 | 1.6 / 14.0 | rejected: CPU |
| `--max-semi-space-size=4` + 2 arenas | 166 | 201 | 203 | 3.85 | 1.4 / 5.5 | rejected: semi-space part did not repeat |
| `--v8-pool-size=2` | 194 | 292 | 291 | – | – | rejected: within noise |
| `--max-old-space-size=256` | 192 | 227 | 227 | – | – | rejected: a large Brain could run out of heap |

Kept as well: `chrono-node/en` instead of `chrono-node` (`lib/when.ts`, `convex/lib/recall.ts`), which loaded thirteen
more languages than Perry reads: the backend's chunk 1.60 → 1.47 MB, and 130 kB less script on the to-dos page and the
Board.

What the idle process holds (heap snapshot and `v8.getHeapSpaceStatistics()`, Node 22, after the load): V8's heap
about 70 MB (25 MB compiled code, 20 MB strings, of which about 11 MB is the source text of the loaded chunks), file-backed
pages about 60 MB (Node itself, ICU, shared libraries), the rest native allocations. No native add-on is mapped
(`natives` is empty: sharp, SWC, ONNX Runtime and canvas are not loaded). The peak right after the load is old-space
garbage, which V8's memory reducer returns about 30 s into idle.
