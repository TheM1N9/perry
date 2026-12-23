# Children lifecycle: how a child's end can fail to reach its parent

Written before the end-to-end run (`run.ts`), as AGENTS.md asks. Each line: the failure, what Perry does now, and
where it is checked. "Once" means one completion event and one hidden turn in the parent chat.

## Workers (`perry worker run`)

| # | Failure | What happens | Checked |
| - | --- | --- | --- |
| 1 | Worker exits 0 | Supervisor's exit event → `done` with RESULT.md | run.ts success |
| 2 | Worker exits non-zero, no result file | `failed`, exit code, last 16 KiB of output | run.ts non-zero |
| 3 | `kill -9` of the worker | Supervisor sees SIGKILL → `failed`, signal | run.ts kill9 worker |
| 4 | `kill -9` of supervisor and worker (OOM, crash) | Heartbeat lapses (150 s) and both pids gone → `lost` | run.ts lost |
| 5 | `kill -9` of the supervisor alone | Worker's pid still alive → kept running; when it ends, `lost` with what it left (RESULT.md) | run.ts supervisor only |
| 6 | Supervisor dies after the worker exited, before delivery | `exit.json` was written first; sweep delivers that outcome | code path in workers.ts `lose` (exit record) |
| 7 | Perry down when the worker exits (restart, update) | Supervisor retries (0.5 s doubling to 30 s) until Perry is back | run.ts restart |
| 8 | Perry restarted while a worker keeps running | Startup sweep: stale heartbeat but pid alive → still running; beats resume | run.ts restart (other workers kept running across it) |
| 9 | Computer sleeps | Perry and supervisor stop together; on wake the pid is alive → never lost for a stale beat alone | by design (pid check), not simulated |
| 10 | Reboot | Pids gone, or started before this boot (pid reuse guard) → `lost` at startup sweep | `alive()` boot-time guard |
| 11 | Worker never notifies, writes nothing | Supervisor reports its exit anyway, with the output's tail | run.ts never notifies |
| 12 | Worker notifies itself (twice), then exits | Same event id: one event; the exit report is a duplicate | run.ts duplicate |
| 13 | Notify after expiry | 401; the supervisor stops trying (no event) | worker-webhook replay "expired token" |
| 14 | Parent busy | Turn queued behind (or joins) its running turn | run.ts busy parent |
| 15 | Parent queue full (10 waiting) | Event saved `pending`, retried 4 s→60 s; Needs you after 15 min | worker-webhook replay "full queue" |
| 16 | Perry paused | Event saved `pending`; admitted on resume | worker-webhook replay "paused" |
| 17 | Parent deleted | Main chat gets the turn; Needs you says so | admit() orphan branch; replay "deleted origin" |
| 18 | Remote worker, its computer unreachable | Main computer marks it lost after 30 min without a synced heartbeat | sweep remote branch (not simulated: needs two synced computers) |
| 19 | Lost by mistake, then the worker reports | Lost event has its own id (`…:lost`); the real completion still gets through and the worker is running/done again | beat()/accept() |
| 20 | Registered, never started | Shown "Queued"; lost at token expiry (7 days) | sweep pid-undefined branch |
| 21 | Many workers at once | One sweep chain for all; one scheduled retry per *undelivered* event only | run.ts 50 concurrent |
| 22 | No worker running | No sweep scheduled, nothing runs | run.ts idle CPU + `_scheduled` count |

## Tasks and child chats

| # | Failure | What happens |
| - | --- | --- |
| 23 | Handoff turn fails 3 times | `waiting`, now also in Needs you; retried at next use of the chat, resume or restart |
| 24 | Parent deleted with a handoff pending | Was deleted with the chat; now sent to the main chat and listed in Needs you |
| 25 | Parent deleted before the handoff | handOff redirects to the main chat, listed in Needs you |

## Engine subagents

| # | Failure | What happens |
| - | --- | --- |
| 26 | Parent run crashes or is stopped with a subagent "running" | Listed as Lost in the Agents panel (derived from the run's status, no write) |

## Gaps left open by the first round (checked by `gaps.ts`)

Written before `gaps.ts`. Each is a way a child's report could still miss the owner.

| # | Failure | Before | Now | Checked |
| - | --- | --- | --- | --- |
| 27 | A worker's report is queued behind its busy parent; the owner stops the chat (Delete refuses a busy chat, so that comes first) and deletes it | Stop ended the report's hidden turn with the rest of the queue; the event stayed `queued` in a chat that no longer exists. Nobody was told | The prompt is kept until the report's run is answered, so deleting the chat sends an unanswered report back to `pending`; it is delivered to the main chat and listed in Needs you | gaps.ts deletedQueued_* |
| 28 | The parent's reply to the report fails (engine error), then the chat is deleted | Same as 27 | Same as 27: only an answered report counts as read | same path as 27 |
| 29 | `systemd-run` (or the supervisor itself) fails after the 300 ms start check | Printed as started; the registration stayed `running` with no pid and was reported lost at the 7-day expiry | The supervisor says it started (one line on a pipe) once it has spawned the worker; anything else is a failed start. A failed `systemd-run` falls back to a plain detached start | isolated start check (Linux-only path) |
| 30 | No supervisor can start at all | Same as 29 | `perry worker run` reports the worker failed to its chat at once, with its scoped token, and exits non-zero | gaps.ts noSupervisor_* |
| 31 | A task queued from a contact chat: its report goes to the owner's chat, fails three tries, then is answered there | Stayed in Needs you, said "the chat that queued it was deleted" | Only a deleted origin counts as redirected; answered where it was meant to go, it leaves Needs you | gaps.ts contactTask_* |
| 32 | The E2E run fails while launches are in flight | Supervisors not yet printed were never killed | Cleanup finds every process whose environment names this run's home | run.ts / gaps.ts cleanup |
