# Runner: idle writes and terminal output

Two costs from the runner on a long-running Perry:

- **Idle check-ins.** Every 30 seconds the runner checked in and reported its engines, and both rewrote the `runners` row even when nothing had changed. Each write is a change event sent to every open dashboard tab and phone, and each of those re-runs its queries.
- **Terminal output.** Every 150 ms report sent the whole 128 KB tail. The server rewrote it, and every dashboard was sent the whole tail again, because a tail that slides has no common prefix to patch against.

## What changed

- `convex/engines.ts` `recordEngines`: returns without writing when the reported statuses equal the stored ones, ignoring `updatedAt`. An engine's `updatedAt` now moves only on a real change. `engines.list` no longer returns `updatedAt`: no screen read it (dashboard or `mobile/`).
- `convex/runner.ts` `checkIn`: still writes `lastSeenAt` on every check-in, so it is never older than one 30 s interval and a single missed check-in never shows the runner offline (online means seen within 90 s). The other fields (platform, hostname, workdir, policy) go into that write only when they changed. With engine reports skipped, idle `runners` writes go from 4 to 2 a minute.
- `runner/machine-host.ts`: the buffer grows by appending and is cut back only once it passes twice the 128 KB tail. Each report sends only what came after the last acknowledged offset, capped at the tail. A report that was lost, or committed but not acknowledged, is sent again from the same place.
- `convex/machines.ts` `terminal`: appends only the part past what is stored, so a retry or an older runner's whole tail adds nothing twice. A report that starts past the stored end replaces the stored tail. The stored tail is cut back to 64 KB, starting on a line, only once it passes 128 KB, so between cuts every change is an append and the dashboard gets a patch (`server/query-share.ts`). A report that adds nothing writes nothing. An exited terminal can't be reopened by a late report. Pruning old sessions runs only when a session opens or ends.
- `components/dashboard/chat/panel/terminal.tsx`: unchanged. It already writes only what is past the offset it has written, and resets when the stored tail starts after it. Both paths are exercised below.

## The check

`run.ts` (removed after verification; restore it with `git show 5643b4e5:artifacts/runner-idle-terminal/run.ts`) runs Perry's backend the way `perry run` serves it: `/api/backend/call` through `server/api.ts`, and the change stream route. It starts the real runner (`runner/index.ts`) as its own process, with stand-in Codex (signed in) and Claude Code CLIs. A dashboard client (`client/backend.ts`) follows `machines:state` and replays the terminal panel's write logic. Run with `bun artifacts/runner-idle-terminal/run.ts <checkout> <out.json> 180`, once on `origin/main` (`main.json`) and once on this branch (`branch.json`), on the same Mac.

**Idle, 180 s, one runner, one dashboard tab following `engines:list` as the sidebar does:**

| Per minute | main | branch |
|---|---:|---:|
| Change events (all tables) | 4.67 | 3 |
| `runners` writes | 4 | 2.33 (2 nominal; the 180 s window caught one extra check-in) |
| Runner HTTP calls (its queries re-run after each change) | 35 | 35 |
| Dashboard refetches | 2 | 2 |
| Dashboard bytes received | 8,304 | 257 (the refetches now answer "unchanged") |

The rest of the idle events are the server's own crons (`jobs`, `updates`), which are the same on both.

**A real terminal printing 3,000 lines of 80 characters (about 240 KB in 16.5 s), with the dashboard losing its change stream for 2 s midway:**

| Per second | main | branch |
|---|---:|---:|
| Runner to server | 591,836 B | 15,161 B (39x less) |
| `terminalSessions` row bytes rewritten in SQLite | 591,745 B | 485,010 B |
| Server to dashboard, uncompressed | 196,341 B | 20,999 B (9.3x less) |
| Server to dashboard, gzipped | 10,588 B | 2,509 B |

SQLite still rewrites the whole row on every report, because a document store rewrites the document it patches. Making that append-only too would need a chunk table like `turnStreamChunks` (a schema change, not made here).

Checks, all passing on both (`checks` in each file):
- **Steady output:** the dashboard shows all 3,000 lines in order, with no gaps or repeats, after losing and regaining its change stream.
- **Lossy reports:** 1 in 5 terminal reports dropped, and 1 in 7 committed but reported as failed. Output is neither dropped nor repeated.
- **Flood:** 25,000 lines at once. The dashboard ends on the latest line, and every line after its reset is contiguous.
- **Fresh dashboard:** a dashboard opened afterwards gets a tail of 128 KB or less, contiguous and ending on the latest line. On the branch it starts on a whole line.
- **Idle runner:** stays online in every one-second sample through 180 s of idle check-ins (`lastSeenAt` at most 30 s old).
- **Dropped check-in** (branch only; added after `main.json` was taken): one check-in is lost on the way, and the runner still shows online in every sample until the next one lands (`lastSeenAt` at most 59 s old).
- **Engine change:** a real change (Claude Code signing in) is still written within one check-in.
- **Close:** closing the terminal records its exit.

Existing replays run on this branch, all passing: machine-lifecycle, choose-engine-setup, engine-protocol, task-presence, unattended-work, parallel-sessions, message-lifecycle, job-share-file, full-access-approvals, worker-webhook, guest-files, indexed-reads, prompt-speed, security-audit, security-lifecycle.
