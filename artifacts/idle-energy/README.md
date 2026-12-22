# Idle energy: server, runner, sentence model, pet (macOS)

Issues #734, #735 and #736 (follow-ups to #691). Three scripts, each repeatable on a Mac, none touching the owner's
Perry (`~/.perry`, Perry.app) or the real mouse and keyboard.

## `run.ts`: an idle Perry, per process

```sh
pnpm build && (cd pet && pnpm install)
bun artifacts/idle-energy/run.ts <outDir> <label> [--pet] [--settle-s 150] [--idle-s 60] [--watch-s 0]
```

It starts a production Perry (next-server and the real runner) on a spare port with a temp `PERRY_HOME`, seeds ten
Brain lines (so the startup embeds, as an owner's does after a day of chats), and with `--pet` a throwaway desktop pet
from `pet/` on that home. The sentence model is copied from `~/.perry/models` when it is there, so nothing downloads.
A change stream is held open as a connected client's. After `--settle-s`, nothing is asked of Perry for `--idle-s`:

- `loadAverage`: the machine's load at the window's start and end. Compare runs only under the same load.
- `cpuByGroup`: server (next-server and its children, the sentence model's process among them), runner (and the
  engine CLIs it starts), pet (Electron and its helpers): mean CPU % of one core over the window, and the p50, p95,
  p99 and max of the per-second samples. Children that live less than a second count, from `ps` every 100 ms
  (a lower bound: CPU used after their last look is missed).
- `processes`: each long-lived process's CPU %, idle wakeups a second (top's `IDLEW`), RSS and physical footprint
  (`footprint`, what Activity Monitor calls Memory; RSS hides what macOS compressed).
- `spawnedDuringWindow`: the short-lived children by command.
- `changeStream`: changes a connected client was told about a minute, by table.
- `embedWorker`: whether the sentence model's process runs, and its footprint, every 10 s from start to the end of
  `--watch-s`.

Results go to `<outDir>/<label>.json`. For a before/after, build the base in a second worktree, copy `run.ts` into
it, and alternate the two (before, after, before, after) so both see the same load.

## `embed.mjs`: the sentence model's process alone

```sh
node artifacts/idle-energy/embed.mjs <outDir> [ref=origin/qa]
```

Forks `server/embed-worker.mjs` as it is at `ref`, then as it is in this checkout, on the same 192-line fixture Brain
and six questions: load and batch time, footprint after load, its peak while embedding, after the batch and 3 s
later, whether it exits when disconnected, whether every question's top five lines are the same, and the largest
difference between the two workers' vectors.

## `engine-look.ts`: one look at the engines

The runner's heartbeat used to look at every engine each 30 s, which runs their CLIs. Under `/usr/bin/time`, whose
user + sys include the children it waited for (command in the file's header): one look cold, then three 30 s apart.

## Ways it could fail (written before the runs)

- The window counts the harness's own probing: `ps`, `top` and `footprint` are separate processes, never under Perry's.
- A CLI or probe that starts and ends between two `ps` looks is missed: the spawn counts and their CPU are lower bounds.
- Startup work (indexing, the first embed, the pet's first paint) lands in the window: `--settle-s` is past it, and
  the sentence model's timeline shows when it loaded.
- The pet never comes to rest (a bubble, onboarding): its rows would show it, and its renderer's wakeups.
- Per-second CPU from `ps` has 10 ms resolution: one-second samples under 1% are noise; the mean is over the window.
- Another program loads the machine during one run and not the other: `loadAverage` is recorded with each.
- The run leaves Perry, the pet or the temp home behind: `finish()` stops them and deletes the home.
- The throwaway pet hears this Mac (found in a run, not foreseen): its call detector saw a call here and its Notetaker
  started, on the real microphone. Now its microphone is a second of silence (`PERRY_PET_FAKE_MIC`), and an `osascript`
  first on its PATH still runs the detector's probe, so its cost counts, but always answers "no call".

## Results (this Mac, 2026-12-18)

`origin/qa` at cac08f04 (built in a second worktree) against this branch, alternated, 150 s settle, 90 s idle
window, pet on. `results/{before,after}-N.json`. Pairs 1 and 4 are left out: in pair 1 the before run started at a
load average of 285 (other agents' iOS Simulator), and in pair 4 the throwaway pet's Notetaker started (see above), so
neither run was at rest.

| pair | run | load avg (1 min, start→end) | server CPU % mean / p95 / p99 / max | runner CPU % mean / p95 / p99 / max | pet CPU % mean / p95 / p99 / max | sentence model in the window | next-server MB | pet MB | pet GPU / renderer wakeups/s | engine CLIs the runner started |
|---|---|---|---|---|---|---|---|---|---|---|
| 2 | before | 3.17→3.97 | 0.46 / 1 / 23 / 23 | 0.27 / 1 / 11 / 11 | 1.25 / 9 / 13 / 13 | 1189 MB, 0.27% CPU | 108 | 141 | 0.1 / 0.03 | claude auth status ×3, opencode --version ×1 |
| 2 | after | 3→4.31 | 0.24 / 1 / 8 / 8 | 0.04 / 0 / 1 / 1 | 2.01 / 13 / 15 / 15 | not running | 112 | 138 | 0.14 / 0 | none |
| 3 | before | 12.32→8.06 | 0.55 / 1 / 32 / 32 | 0.13 / 1 / 4 / 4 | 1.68 / 13 / 15 / 15 | 1113 MB, 0.36% CPU | 107 | 138 | 0.01 / 0.01 | none |
| 3 | after | 5.66→3.8 | 0.18 / 1 / 3 / 3 | 0.04 / 0 / 1 / 1 | 2.02 / 14 / 17 / 17 | not running | 112 | 146 | 0.26 / 0.04 | none |
| 5 | before | 5.48→8.03 | 0.51 / 1 / 20 / 20 | 0.6 / 1 / 28 / 28 | 2.36 / 16 / 28 / 28 | 1116 MB, 0.22% CPU | 113 | 149 | 0 / 0.01 | claude auth status ×2, opencode --version ×2 |
| 5 | after | 7.23→5.2 | 0.19 / 1 / 4 / 4 | 0.08 / 1 / 2 / 2 | 2.22 / 15 / 17 / 17 | not running | 129 | 142 | 0.01 / 0.01 | none |

- **Sentence model (#734):** before, its process holds 1.1–1.2 GB (1.6 GB peak) and uses 0.2–0.4% CPU for 10
  minutes after the startup embed; after, it exits 60 s after its last use (gone by 70 s in every run), so 0 MB and
  0% while idle. It loads again in about 1 s on the next search.
- **Server CPU (#736):** next-server plus its children, mean 0.46–0.55% → 0.18–0.24%, p99 20–32% → 3–8%. Most of the
  drop is the sentence model's process no longer idling; next-server itself is unchanged at about 0.2%.
- **Runner CPU (#736):** 0.13–0.60% → 0.04–0.08%, p99 4–28% → 1–2%. Before, the heartbeat looked at every engine each
  30 s, and every few minutes that started `claude auth status` and `opencode --version`; after, a look that finds no
  change waits twice as long for the next, up to 5 minutes. `engine-look.ts` here: one cold look takes 3.7 s of CPU
  with its children (3.2 user + 0.5 sys); three looks 30 s apart take 4.6 s.
- **Pet (#735):** unchanged by this branch, and already near the issue's target at rest: GPU process 0–0.26 idle
  wakeups a second, renderer 0–0.04. Its CPU, 1.3–2.4% mean, is mostly the call detector's `osascript`, started
  every 10 s (about 0.1 s of CPU each, 9 in a 90 s window), and the main process's pointer check (4 a second).
- **ONNX Runtime options (#734, measured and not kept):** `embed.mjs` with `enableCpuMemArena: false,
  enableMemPattern: false` gave the same vectors (largest difference 0) and the same top five for every question, but
  the peak stayed at 1.53–1.59 GB, the footprint held after a batch went down in one run of three (702 against 1580
  MB) and not in the other two, and the 192-line batch was 10–38% slower (`results/embed-arena-off-*.json`). Batches of
  8 instead of 32 gave the same peak. Retiring the process is what frees the memory.

## `calls.ts`: the call detector on CoreAudio events (#735)

```sh
bun artifacts/idle-energy/calls.ts [out.json]   # macOS; about 2.5 minutes
```

The pet asked osascript who holds a microphone every 10 s (`pet/notice-calls.js`), about 0.1 s of CPU each time, forever.
The desktop helper (`pet/computer/Mac.swift`, built, signed and shipped as `perry-computer` already is) now has a
`--calls` mode: CoreAudio listeners on the process list and on each process's "running input" answer, as one JSON line,
in the osascript probe's shape (the same properties, bundle ids and window list), so the classifier is unchanged and the
helper asks for nothing the probe did not (no microphone is opened; window titles still need Screen Recording, which is
never requested). The pet asks it again ("p") every 10 s only while a calling app or browser holds a microphone, or a call
is on or just ended (the 8 s hold and 15 s gap are timed as before); a system service holding one (MediaRemoteUIService
does on some Macs) asks nothing. Without the helper (macOS before 14.2, a source install without Swift tools, or the
helper dying) the probe runs every 10 s as before. Windows keeps its PowerShell probe every 10 s (a native helper there
would wait on the ConsentStore registry key); Linux has no call detection, so nothing runs.

It builds the helper from this checkout as releases do and checks: its first answer (in the probe's shape, within 2 s);
"p" answered at once; the same holders as the osascript probe; at rest for 30 s, no CPU to speak of; silence played out
(`afplay -v 0`, output only) changes CoreAudio's process list and is told within a second, with no new holder; stdin
closing ends it. Then the detector against a stand-in helper answering from a script: Zoom holding the microphone is a
call after 8-10 s, asked every 10 s, over 15-20 s after it lets go, then nothing asked; a system service holding it: no
call, nothing asked; an older macOS, the helper dying at start or mid-hold, or no helper: osascript every 10 s, no call
made up.

Ways it could fail (written before the runs):
- It opens a microphone: it never does; the only audio is silence played out, and holders come from someone else's use.
- The helper names holders differently from the probe (a false positive or a missed call): checked against the probe on
  this Mac's state, and, outside the artifact, on 75 running processes given as holders to patched copies of both (35
  of all kinds and 40 nested helpers such as Chrome's and Raycast's): every name list identical, and the window lists
  the same but for one tab title that changed between the two reads.
- Another app on this Mac uses audio during the rest window: the helper answers, which is it working; its CPU is what is
  checked.
- A real call on this Mac during the run: the real helper reports it; the stand-in cases do not read this Mac.
- Timing: the stand-in cases run in real time (70 s); a loaded Mac could push an answer past a bound.
- A call that is a held microphone without CoreAudio's process list (before macOS 14.2): not testable on this Mac; the
  helper says `unsupported` there and the probe's own frontmost-app fallback runs, as before.
- Leftovers: the helper, the stand-ins and the temp folder are killed and removed in `finally`.

Results: `results/calls.json` (14 of 14 on macOS 27.3).

### The pet at rest, before / after (`run.ts --pet`, 150 s settle, 60 s idle, alternated)

Same server build (`origin/qa` 259401b8) for both; the pet from `origin/qa` against this branch.
`results/pet-{before,after}-N.json`, made with `run.ts` as #795 has it (which adds the `window` field). With the helper the throwaway pet reads this Mac's real CoreAudio state (no
microphone is opened; its own microphone is the fake one, `PERRY_PET_FAKE_MIC`).

| pair | run | pet CPU % mean / p50 / p99 / max | osascript runs | GPU process CPU % / wakeups/s | renderer CPU % / wakeups/s | main CPU % | helper CPU % / MB |
|---|---|---|---|---|---|---|---|
| 1 | before | 2.05 / 0 / 14.9 / 14.9 | 6 | 0.07 / 0.15 | 0.15 / 0.05 | 0.65 | — |
| 1 | after | 1.07 / 1 / 4.1 / 4.1 | 0 | 0.05 / 0.03 | 0.07 / 0.08 | 0.95 | 0.03 / 4.6 |
| 2 | before | 16.66 / 19.8 / 39.7 / 39.7 | 6 | 7.22 / 7.17 | 5.91 / 1.65 | 2.41 | — |
| 2 | after | 0.28 / 0 / 2 / 2 | 0 | 0 / 0.02 | 0.02 / 0.02 | 0.15 | 0.1 / 4.5 |
| 3 | before | 2.56 / 0 / 19.8 / 19.8 | 6 | 0.02 / 0 | 0.22 / 0 | 0.45 | — |
| 3 | after | 1.28 / 0.7 / 8.8 / 8.8 | 0 | 0.12 / 0 | 0.32 / 0 | 0.7 | 0.17 / 4.6 |

- osascript: 6 runs a minute → none; the per-second tail of the pet, which those runs made (p99 15-20%), falls to 2-9%.
  The helper costs 0.03-0.17% and 4.6 MB. What is left of the pet's mean is mostly the main process's 4 Hz pointer check.
- **#735's GPU wakeups:** at rest the GPU process is at 0-0.15 wakeups a second in 5 of these 6 runs and in 3 more runs
  made to look for it (0-0.1, with DevTools: no running animation, the rig at rest), so the issue's 10 a second does not
  hold after #762. Before-2 is the exception: 20 s into its window a `petPresence` write arrived (the pet reporting the
  owner's activity on this Mac, where the throwaway pet's window sits on their screen) and the pet woke and animated,
  as it does for the owner, for the rest of the window. That is the pet working, not idle drawing, so nothing is changed
  there; it is not counted as an effect of this branch either.

## `attribute.ts` and `count.cjs`: what runs in next-server while idle

```sh
pnpm build
bun artifacts/idle-energy/attribute.ts <out.json> [--runner] [--load notify|run] [--settle-s 90] [--idle-s 60]
```

A production Perry on a temp `PERRY_HOME` and port with `count.cjs` loaded into next-server (`NODE_OPTIONS=--require`)
and a change stream held open. After `--settle-s`, a window of `--idle-s`: the process's CPU (`ps`, mean and per 10 s),
and from inside it the backend calls by name with their CPU, the change events by table, and the timers that fired by
where they were set. `--runner` adds the real runner. `--load` then gives 50 chats a worker's completion each, as #763's
end-to-end run did (`notify`: `perry notify`, which every Perry has; `run`: supervised `perry worker run` workers, waited
on until all are delivered and no sweep is scheduled), and measures a window right after and one two minutes later.

Ways it could fail (written before the runs):
- The counting changes what it counts: wrapping timers and calls costs CPU. Compare windows of one tool, never its CPU
  with `run.ts`'s.
- A call's CPU is approximate: anything else running before it settles counts too. At rest that is little.
- Timers set before the preload (none: it loads before Next) or with `setImmediate` are not counted; promise timers
  (`node:timers/promises`) are counted when set, not when they fire, and are not timed.
- 10 s samples from `ps` have 10 ms resolution: 0.1% is one tick.
- A window that catches a one-minute cron or not differs by its cost: compare means over the same length.
- The load's own tail (turns being admitted, supervisors exiting) lands in the window right after it: hence the second.

## Server idle, 2026-12-22 (#736, #763)

### What ran while idle (`origin/qa` 6977d062, server + runner + one change stream, 120 s window)

next-server used 274 ms of CPU in 120 s (0.23% of a core) for 206 backend calls. Most of it was not the calls themselves
but the HTTP requests behind them:

| what | how often | why |
|---|---|---|
| The runner's subscribed queries re-asked over HTTP | 16 queries every 30 s | Its check-in writes `lastSeenAt` on its `runners` row, and every one of its queries reads that table to authenticate (`authenticate`, by token) |
| `whatsapp:link` | every 3 s (40 in 120 s) | WhatsApp not linked: the loop asked again every 3 s; its inbound loop also woke every 500 ms (every 250 ms while linked, with a mutation each time) |
| `secrets:get` | every 15 s | Telegram with no bot token asked again every 15 s |
| the sync engine's role timer | every 2 s | Asks who is main even with sync off, where the answer is always "this computer" |
| crons (`recovery:sweep`, `jobs:tick`, `updates:tick`, …) | 9 a minute | Each 0.2-3 ms; left as they are |

### What changed

- A read of a runner by its token depends on a narrower scope (`runners:by-token`, `lib/notes-read-dependencies.ts`)
  that a write changing only `lastSeenAt` does not touch. Every other read of `runners` (who is online, the Computers
  screen) still wakes on each check-in. A revocation, a new token or any other field still wakes the runner's queries.
- `runtime.whenChanged(tables, ms, signal)`: one listener on the change events for every waiter. WhatsApp waits on
  `whatsappLink` (unlinked, and for an unlink while connected) and `whatsappInbox` (new messages; a message held back
  is retried when its lease ends), Telegram on `secrets`, each looking again after 60 s at most.
- The sync engine's 2 s role timer runs only while sync is on.

After (same 120 s window): 84 ms of CPU for 102 calls; the runner's queries are no longer re-asked, `whatsapp:link` 2,
no 2 s timer. What is left is the crons and the runner's own 30 s heartbeat (check-in, turn recovery, limits).

### Before / after (`run.ts`, server + runner, no pet, 150 s settle, 60 s idle, alternated)

`origin/qa` 259401b8 built in a second worktree against this branch. `results/server-{before,after}-N.json`.

| pair | run | load (1 min) | server CPU % mean / p50 / p99 / max | runner CPU % mean / p99 / max | next-server MB | runner MB | change events / min | next-server wakeups/s |
|---|---|---|---|---|---|---|---|---|
| 1 | before | 3.1→2.9 | 0.20 / 0 / 7 / 7 | 0.07 / 1 / 1 | 97 | 51 | 2 (runners) | 0.95 |
| 1 | after | 2.5→3.3 | **0.03** / 0 / 1 / 1 | 0.05 / 1 / 1 | 98 | 48 | 2 (runners) | 0.05 |
| 2 | before | 3.1→8.2 | 0.22 / 0 / 7.3 / 7.3 | 0.07 / 1 / 1 | 91 | 48 | 2 | 0 |
| 2 | after | 4.3→4.6 | **0.07** / 0 / 1 / 1 | 0.07 / 2 / 2 | 87 | 48 | 2 | 0 |
| 3 | before | 3.9→4.7 | 0.27 / 0 / 8.9 / 8.9 | 0.08 / 1 / 1 | 84 | 48 | 2 | 0.48 |
| 3 | after | 4.7→9.6 | **0.08** / 0 / 1.9 / 1.9 | 0.08 / 2 / 2 | 96 | 48 | 2 | 0 |

The server is under the 0.2% target in every pair (0.03-0.08%, from 0.20-0.27%), and its per-second tail falls from
7-9% to 1-2%: the burst was the 16 re-asked queries landing in the same second. Memory is unchanged. `top`'s IDLEW is
often 0 for both in a 60 s window, so wakeups are better read from `attribute.ts`'s timer counts.

### #763 and idle CPU

#763 reported the server tree at 0.07-0.10% of a core idle before its 50-worker load and 0.40-0.47% after, on Linux,
over 30 s windows. Measured here with and without it, the same load on both (server only as #763's run was, 60 s
windows; `results/763-*.json`). These were taken with the draft of `attribute.ts`: the same windows, load and counts,
but its result names its windows `before`/`after`/`after+3min` (the supervised run: `before`/`right-after-30s`/
`then-60s`/`after+2min`), lists each call twice (`call …` and `runMutation …`), holds each call's CPU in milliseconds
under `calls` and their counts under `callCounts`, and has no `timers`.

| build | load | before the load | right after | 2 min later | change events in the windows |
|---|---|---|---|---|---|
| cba39f51, the commit before #763 | 50 × `perry notify` | 0.083% | 0.066% | 0.066% | none |
| 7d1f8819, #763 merged | 50 × `perry notify` | 0.099% | 0.116% | 0.066% | none |
| 7d1f8819, #763 merged | 50 × supervised `perry worker run`, measured as #763 did, once all were delivered and no sweep was scheduled | 0.083% | 0.065% (30 s), then 0.132% (60 s, one `updates:tick` of 13 ms in it) | 0.083% | none |
| this branch | 50 × `perry notify` | 0.00% | 0.017% | 0.033% | none |

With and without #763 the idle server is the same within the noise (the windows differ by up to 0.05 points, the 0.132%
one only by catching `updates:tick`), and no #763 code runs while idle: there are no change events at all,
`workers:sweep` is not scheduled, and every call counted on both builds is a cron or loop that predates #763 (no
`workers:` function is among them; which crons a window catches varies, e.g. `wake:*` once).
The 0.40-0.47% was not reproduced. It came from a single 30 s window per side on Linux, whose `/proc` ticks are 10 ms
(0.1% of 30 s is 3 ticks), the second taken right after the load, with a headless dashboard open in both; whatever it was, it was not idle
work that #763 added. This branch's fixes take the server below #763's own "before" anyway.

### The worker supervisor's memory (#763)

Measured on this Mac (`ps` RSS and `footprint`, the physical memory macOS charges; 3 supervisors each, `sleep 90` as the
worker, a local stand-in for Perry taking the heartbeats), after the first heartbeat and after the second:

| runtime | RSS MB | footprint MB |
|---|---|---|
| Bun, as a checkout runs it (today) | 21.2 | 6.4 |
| Bun `--smol` | 18.6 | 6.4 |
| Bun, `node:http` instead of `fetch` | 26.4 | 9.5 |
| Node 26 | 44.9 | 33 |
| Node 26, `--max-semi-space-size=1 --max-old-space-size=16` | 60.1 | 41.7 |
| Electron's Node, as an installed release runs it | 79.4 | 28 |
| Electron's Node, `node:http` instead of `fetch` | 85.6 | 27 |
| Electron's Node, `--v8-pool-size=1` (with or without `--max-semi-space-size=1`) | 79.5 | 28 |

#763's 33.5 MB was Linux RSS under Bun, which counts the runtime's shared, file-backed pages in every process; what each
supervisor costs on a Mac is its footprint, 6.4 MB under Bun. Nothing measured lowers it soundly: `--smol` trims RSS by
2.6 MB and footprint by nothing, `node:http` costs more than `fetch` under Bun, and with `--jitless` (Node, small heap)
or `--lite-mode` (Electron) the supervisor exited before its first heartbeat. An installed release runs the supervisor on Electron's Node, 28 MB each, which is the
runtime's own floor. Lowering that means one supervisor per computer for all workers, or a native one; that is a change
to how workers are run, left to a follow-up (it is #763's own suggestion).
