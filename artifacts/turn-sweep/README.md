# Recovery's sweep and slim finished turns

Recovery's sweep (`convex/recovery.ts`, every 30 seconds) used to read the 300 newest turns, look each one up again by its run, and read every chat. It only acts on turns that aren't finalized yet. Every turn also kept what it was sent with (instructions, history, recalled memory): about 120 kB of a turn's JSON, kept after nothing needed it. Now:

- the sweep reads unfinalized turns through an index (`by_inputs_cleared_finalized`), and only chats with `pendingTurns > 0`;
- finalizing a turn clears its inputs in the same write. Turns finalized before this change are cleared 40 per sweep. That pass also repairs a legacy trace left running, once per turn instead of every sweep;
- the store skips a write that changes nothing, and doesn't report its table as changed.

`run.ts` (removed after verification; see below) copies a Perry database into a scratch folder and drops its saved credentials from that copy. It runs `recovery:sweep` 30 times through Perry's own Runtime, and times `dashboard:getChatMessages` (newest 50) on the chat with the most turns, before and after the sweeps. The run here used a copy of the owner's database: 772 turns, 411 chats, 87.5 MB of turn JSON. The JSON files hold counts and times only.

| Node 22 (what Perry runs on) | main | branch |
|---|---:|---:|
| Sweep, steady (p50) | 136 ms | **0.16 ms** |
| Sweep: statements / rows read | 623 / 1,026 | **11 / 12** |
| Turn JSON after the sweeps | 87.5 MB | **12.3 MB** |
| Sweeps spent clearing old turns (one time only) | — | 20, ≤ 62 ms each |
| Open the longest chat (152 turns), after the sweeps | 14.2 ms | **3.8 ms** |

Under Bun the sweep went from 84 ms to 0.15 ms (`main.json`, `branch.json`). Other agents were busy on the same machine, so single times are noisy. The statement and row counts are exact.

The file doesn't shrink on disk until it is vacuumed, which Perry never does by itself. SQLite reuses the freed pages for new writes.

To run it again: `git show <this PR's artifact commit>:artifacts/turn-sweep/run.ts > artifacts/turn-sweep/run.ts`, then make a consistent copy of the database first (`sqlite3 -readonly ~/.perry/perry.sqlite ".backup /tmp/perry-copy.sqlite"`) and run `bun artifacts/turn-sweep/run.ts /tmp/perry-copy.sqlite <out.json> 30`. Never give it the live file.
