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
