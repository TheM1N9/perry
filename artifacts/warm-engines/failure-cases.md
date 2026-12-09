# Warm engines and idle compaction: how it could fail

Written before `run.ts` (case 5 when the Codex stand-in joined it). Each case names the check in
`run.ts` that catches it.

The replay runs Perry's backend in this process (the same `Runtime`, schema, functions and
`/api/backend` routes `perry run` serves), the real runner (`runner/index.ts`) as its own process,
and the real `claude` CLI through the installed Claude Agent SDK, pointed at a stand-in Anthropic
API on localhost (`ANTHROPIC_BASE_URL`): no request leaves the machine, nothing is spent, and the
owner's `~/.perry`, `~/.claude` and running Perry are never read (temp `PERRY_HOME`, `HOME`,
`CLAUDE_CONFIG_DIR`, a `PATH` with only `claude`, the repo's stand-in `codex`
(`artifacts/choose-engine/fake-cli.ts`, whose app-server logs every request) and system tools).

    bun artifacts/warm-engines/run.ts <outDir>                                   # every check
    bun artifacts/warm-engines/run.ts <outDir> --repo <checkout> --speed-only    # timings of another checkout

`<outDir>/result.json` holds every check, the per-turn timings, each `claude` seen (PID, chat,
peak RSS) and the runner's log. It needs a `claude` CLI (on `PATH`, or `PERRY_E2E_CLAUDE`), so it
is not one of CI's replays.

## Reuse (S3)

1. Each turn of a chat still starts a new `claude` (the MCP headers, or anything else in the
   process key, change per turn) → `reuse.oneProcessPerChat`: distinct `claude` PIDs seen across a
   chat's consecutive turns is 1.
2. A kept process is reused but its tools stop working from the second turn (the grant or chat
   in its headers is no longer accepted) → `reuse.toolsWorkEveryTurn`: a Perry tool call
   (`take_longer`) from the kept process lands on the right turn in turns 1 and 3.
3. Claim to first request is not faster (the runner still does slow work between claim and the
   engine) → `speed.claimToFirstRequest`: median under 500 ms on turns after the first.
4. Two chats share a process, or one chat's process answers another's turn → `reuse.chatsApart`:
   each chat's PIDs are disjoint, and each turn's request carries that chat's prompt.
5. Codex still lets a chat's thread go and resumes it every turn, or a kept thread is used for a
   turn it does not fit → `reuse.codexThreadKept`: every turn of a Codex chat runs on one thread,
   with no `thread/resume` or `thread/unsubscribe` of it after the first.

## Grants (S-c)

6. A grant works between turns (no turn running) → `grants.idleRefused`: a call with the chat's
   headers between turns is refused (401).
7. A chat's grant reaches another chat's turn → `grants.otherChatRefused`.
8. A grant names a session other than the chat's and still acts → `grants.otherSessionRefused`.
9. Deleting the chat leaves its process running, or its grant working → `delete.processEnds`,
   `delete.grantDead`.
10. Removing the computer leaves its processes running, or the grant working → `revoke.grantDead`,
   `revoke.processesEnd`.
11. A runner from before chat grants (X-Perry-Turn) can no longer call tools →
    `grants.turnHeaderStillWorks`.

## Lifecycle that must keep working

12. Stop mid-turn does not stop, or the next turn hangs on a dead process → `stop.interrupted`,
    `stop.nextTurnAnswers`.
13. Steering a running turn is lost or becomes a separate turn when it could have joined →
    `steer.joined`.
14. Approvals: a command waiting for the owner is never asked, or a yes is not applied →
    `approval.asked`, `approval.ran`.
15. Switching the chat's model reuses the old process (wrong model) → `switch.newProcess`, and the
    request names the new model.
16. Restarting the runner leaves `claude` processes behind → `restart.noOrphans`; the chat's next
    turn after the restart answers (`restart.answers`).
17. The pool grows without bound: more processes than `PERRY_CLAUDE_LIVE` while idle →
    `pool.capped`; idle processes are not ended after `PERRY_CLAUDE_IDLE_MIN` → `pool.idleEvicted`.

## Idle compaction (S5, S-d)

18. Compaction runs inside a turn (the summarising request arrives while a turn of the chat runs)
    → `compaction.neverInTurn`.
19. Compaction runs while a turn of the chat is queued → `compaction.skippedWhenQueued`.
20. A turn that arrives during an idle compaction waits for it to finish → `compaction.yields`:
    the turn's request arrives before the compaction's would have finished, and the compaction is
    reported interrupted, not done.
21. Compaction never happens for an idle long session → `compaction.happens`: a summarising
    request after the idle delay, the session's next turn is told memory afresh
    (`recallDigest` cleared).
22. Compaction happens for a short session (wasted plan usage) → `compaction.shortSkipped`.
