# Why the built-in scheduled jobs kept failing

## Two open schedule editors

On QA, open one schedule twice. Change the instructions in one tab. In the
older tab change just the time. Saving it silently restores the old instructions.
The reverse order can undo a reschedule or wake a paused job. Settings also
sent the old time when editing only the name or instructions.

Before changing the editor, cover these failures in the production dashboard.

- Independent edits to name, instructions, time, watch folder or destination
  note overwrite each other. Test both orders and Board alongside Settings.
- Two edits of the same field silently win, an identical retry conflicts,
  a partial change escapes a rejected save, or a refusal drops the draft.
  Retry a request whose name and instructions reach the storage limits.
- A live refresh replaces the values a tab started editing. Run metadata,
  a brief disconnect or another tab pausing the job invalidates a text edit.
- A stale time change re-enables a paused job. An unchanged time gets rounded,
  a one-time job becomes recurring, or a watched folder or trigger gets lost.
  Check both a pause before opening and one during the edit. A later manual
  resume must survive a save in a stale tab. Reopen a consumed one-time job
  and reschedule it, then repeat after the owner explicitly pauses it.
  A one-time job that ran with the editor open stays off after a reschedule,
  or an owner pause is mistaken for a completed run once the old time passes.
  Check a missed run during a global pause, a missed run the owner has
  since skipped, and a run waiting on an engine too.
- An obsolete editor with no original values can still overwrite newer
  work. An edit of a deleted job recreates it. A missing key writes data.
- On an iPhone the software keyboard hides the last routine's fields, or
  selecting one saved value clears an unrelated draft. Edit the final row,
  change its instructions on another device, then check both choices and
  verify that nothing on the phone is committed until Save.
- A test fires a job, calls an engine or leaves a live profile behind.

After `pnpm build`, run `pnpm exec bun artifacts/scheduled-jobs/edits.ts`.
It starts just the production dashboard in a disposable home and writes
`result.json` to the directory passed as the last argument.

### Time conflicts in the browser

1. Open a one-time job for tomorrow at 08:00. In Board, change it to
   09:00 and leave the form open. In a second client, save 09:00:30.123
   for the same date using `jobs:saveFromDashboard` with the original values.
2. Choose **Keep mine**. Verify the saved time stays 09:00:30.123 until
   Save and becomes exactly 09:00:00.000 afterwards. In a separate run,
   **Use saved** and a text-only edit must both preserve 09:00:30.123.
3. After **Keep mine**, change the time again in the second client before
   saving. The conflict must reappear. Test both choices and verify the
   exact stored timestamp rather than the minute shown in the picker.
4. Repeat with a recurring job paused before opening. Moving its time
   must leave **Resume** available. Resume it explicitly and check the
   next run. No form save should trigger an immediate job.

## Built-in job recovery

On a live install, the built-in jobs (Heartbeat, Daily summary, Memory consolidation, Brain review) failed in five
different ways at once. Each one is reproduced here end to end, with fake engines and runners, and shown fixed.

| # | What failed | Cause | Fix |
|---|---|---|---|
| 1 | Two copies of each built-in job, each with its own chat | A computer that **joins** sync empties its data and catches up over the next exchanges (minutes on a real install). It was still main while that happened, so a minute cron's `jobs.tick` found no jobs, made all four again, and synced them back to both computers. | `server/sync/engine.ts`: a computer that joined does no main duties (crons, long scheduled calls) until its first full catch-up. This is kept across restarts. If the other computer never comes back, **Stop syncing this computer** (Settings → Computers → Sync) works without it, and this one runs on its own again. `convex/jobs.ts` (`oneOfEach`): built-ins are unique by key. On every tick, extra copies are retired: they are no longer built-in, are paused and named "(duplicate)", and nothing waits on them. Their chats and history stay, and a schedule, model or note the owner set on one goes to the copy kept. The copy that runs and worked last is kept, and every computer picks the same one. |
| 2 | "The runner for this chat is offline." | `pickRunner` moved a chat only to a runner with the same hostname. | `convex/codex.ts`: a **built-in** job's chat whose computer is offline, revoked or gone moves to an online computer, main first. It starts a new session there, seeded with the chat so far. Jobs the owner or Perry made, and the owner's own chats, stay on their computer and fail with the same message, since they may need its files, apps or browser. Once that computer is removed from Perry, a made job moves, as before, except one that watches a folder: it never moves, and says why (`convex/runner.ts`). |
| 3 | "No conversation found with session ID …" (Claude) at every run | Claude Code keeps sessions as files on the computer that ran them, and nothing handled a missing one. | `runner/engines/claude.ts` detects it and starts a new session that takes over from the old one, seeded with the chat history, as Codex and the ACP agents already did. `convex/codex.ts` (`finishTurn`) also lets go of such a session when an older runner reports the error. |
| 4 | "Grok Build no longer offers the model grok-4.7" | `grok models` still listed a model the agent had dropped, and routing picked it. | `runner/engines/grok.ts`: once a session has said which models it offers, only those are reported. `runner/engines/acp.ts`: a model that routing picked (not the owner) and that the session doesn't offer falls back to the engine's own model instead of failing (`modelFallback`, set in `claimTurn`). |
| 5 | The Heartbeat waited days ("No engine has room") | Past the 90% background cap on every engine that can run it, all background work waits for the reset. | `convex/lib/routing.ts`: essential, cheap jobs (the Heartbeat and one-time reminders: quick tier, fastest model, low effort) may run up to 97% (`ESSENTIAL_CAP`) when nothing has room under 90%. The last 3% stays for the owner's chats. `jobs.tick` lets go of a Heartbeat wait made before this. |

## Running

```bash
pnpm build
bun artifacts/scheduled-jobs/run.ts /tmp/perry-scheduled-jobs        # fixes 2–5, and the dedupe of 1
bun artifacts/scheduled-jobs/join.ts /tmp/perry-scheduled-jobs-join  # how 1 came about
```

Both use `../engine-acp/harness.ts`: a fresh Perry from the production build, on a spare port with a throwaway
`PERRY_HOME`. Each writes `result.json` (in `desk/` for `join.ts`) with every check and what it saw.

- `run.ts` runs the real runner. Claude Code is `fake-claude.mjs`, put first on `PATH`. It speaks the Agent SDK's
  stream-json, keeps sessions as files, answers a missing `--resume` exactly as Claude Code 2.1 does, and reports
  plan limits from `usage.json`. Grok Build is `../engine-acp/fake-agent.ts`, with `grok-retired-model` naming a model
  its CLI lists but its sessions don't offer. Codex gets an empty home. The run stops if any real engine is signed in.
  A second runner ("Old PC") is only reported, then made to look offline (last seen ten minutes ago), then
  removed. About ten minutes.
- `join.ts` runs two servers ("Desk" and "Laptop") and no runner. The laptop joins the desk, and the desk is frozen
  with SIGSTOP for 80 seconds, so the laptop sits mid-catch-up across at least one minute cron. Then it joins again, the
  desk stays frozen, and the laptop stops syncing. About eight minutes.

`result-before.json` and `join-result-before.json` are the same scripts run against `main` before these fixes (7ebd6cdf,
with this folder and the fake agent copied in). `result.json` and `join-result.json` are the runs after.

Some checks pass on `main` too: they guard what must not change (the owner's jobs and chats stay pinned, the heartbeat is
still bounded). On `main`, `join_laptopStartsNoMainDuties` fails only because that version never says it has caught up;
it started no duties there.
