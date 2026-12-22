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
