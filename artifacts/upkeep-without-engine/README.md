# Perry's upkeep before an engine is ready

On a new install nobody has chosen an engine yet, but Perry's built-in jobs
(the heartbeat every half hour from 8 to 22, the daily summary, memory
consolidation and the weekly Brain review) come due anyway. They used to start
a turn that the server refused with "Perry has no default engine yet", so a new
owner found a failed chat they never started. Now a built-in job with no engine
ready for it makes no turn and no chat. It waits for its next time, and the
Board shows "Waiting for an engine" with the reason. Once an engine is set up,
the job runs as before.

```bash
pnpm build
bun artifacts/upkeep-without-engine/run.ts /tmp/perry-upkeep
```

It uses `../engine-acp/harness.ts`: a fresh Perry from the production build on
a spare port with a throwaway `PERRY_HOME`, plus the real runner. Grok Build is
`../engine-acp/fake-agent.ts`. Codex and Claude Code get empty homes and no
keys, and the run stops before anything is sent if a real engine is signed in.
Each built-in job is put on a one-minute schedule, so the server's minute cron
runs it the way it would at its real time. `result.json` in the output folder
holds each check and what it saw. A run takes about five minutes.

1. `noEngineChosen_*`: no engine chosen. The jobs come due, and they produce
   no turn, no chat, no failed run, no `lastError` and no "turn failed" in the
   server's log. Each says why it waits, and the Board shows the daily summary
   as "Waiting for an engine".
   - `pausedForgetsTheWait`: a paused job stops saying it waits, and the
     Board shows it as "Paused".
   - `noEngineChosen_lockableCodexElsewhere_noChat`: still with no engine
     chosen, a second computer reports Codex as signed in and able to work
     without native tools, which is what the heartbeat needs. The heartbeat
     still opens no chat and waits for an engine to be chosen. That computer
     is only reported (`runner:createToken`, `runner:checkIn`,
     `engines:report`) and is revoked afterwards, so nothing can reach a real
     Codex.
2. `signedOut_noTurnOrFailure`: Grok Build is chosen as the default but not
   signed in. Still nothing runs, and the reason names Grok Build.
3. `engineReady_*`: Grok Build is signed in. The daily summary, consolidation
   and Brain review run on it, and the Board stops showing "Waiting for an
   engine". The heartbeat reads accounts without native tools, which only Codex
   and Claude Code can do, so it keeps waiting and says to sign in to one of
   them. It fails nothing.

On `main` (before this change), `noEngineChosen_noTurnOrChat` fails: each
built-in job opens a "⏰" chat the owner never started. `noEngineChosen_saysWhy`
and `noEngineChosen_boardWaits` fail too, and the run stops at step 2.
