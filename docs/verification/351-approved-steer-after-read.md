# Approved hand-offs after an outside read (issue #351)

After an outside read, Perry may still hand approved work to the background task that the owner's own message started or answered in this turn. That hand-off carries the read's taint to the task. Nothing read from outside can choose the task, and nothing read from outside can supply the words.

Failure inventory, recorded before implementation:

- A steer from a turn that read outside data reaches the task without `outsideAt`, so the taint is laundered: the task's next standing change would no longer be held.
- The model widens the approved set: it steers or resumes a task that the owner's message neither started nor answered, or a task queued after the read.
- The approved set is bound from something the model or a source controls (a tool argument, a hidden hand-off turn, a reaction event, a job or guest chat) rather than from the owner's message.
- Free text that came from a source (a shared voice's description, a calendar title) passes as the owner's instructions, either outright or as a fragment of the owner's message that changes its meaning ("delete the files" out of "don't delete the files").
- `artifacts` names a file that this turn did not produce: an old Library item, a path from a source, or a file from another chat.
- An artifact-only steer still reaches a task the owner didn't start or answer.
- A resumed task's next turn loses the taint.
- Other holds loosen: sends, publishing, new spending, job prompts, About me and identity, `install_skill`, `update_contact`, `manage_task_decision`.
- An untainted turn, the Board's own steer, or retries with the same request id change behaviour, or the receipt text changes so a retry is rejected.
- The binding leaks: it outlives its turn or grows without bound.

Verification extends the existing internet-routing harness (real SQLite runtime, MCP endpoint, Composio SDK, synthetic connector fixtures). No live credentials, messages, paid generation or model turns.

## What changed

- **The steer carries the taint.** `tasks.steerTask` reads the steering turn when it commits. If that turn read outside data, the delivery goes in with `outside: true`, so the task's running turn, or its queued follow-up, gets `outsideAt`. The task's own `outsideAt` is set too, so its later turns start as outside. `tasks.resume` sets the task's `outsideAt` the same way when the answer comes from such a turn.
- **The owner's tasks are bound by the server.** `claimTurn` records `ownerTasks` on a turn only when that turn is the owner's own message and starts clean. It binds the chat's tasks that are waiting on the owner (blocked or failed). `queue_task` adds the tasks it starts while the turn is still clean. No tool argument can add to the list, and it lives only on that one turn row.
- **After an outside read**, `steer_task` and `resume_task` still pass for a bound task, but only in two cases. The first is `artifacts`: paths of files attached to this reply, listed in the update as data. The second is the owner's own words: whole sentences from their message, in order. Anything else is held, and the hold says what would pass.
- **Unchanged.** Sends, publishing, new spending, job prompts, About me and identity, `install_skill`, `update_contact` and `manage_task_decision`.

Decision made during implementation: indexing gives every shared file a Library id, so `artifacts` accepts any local file attached to this reply. That includes a Library item shown again in it. The owner sees each file, and only paths are passed on, marked as data.

## Verified on macOS, 9 December 2026

- The new check is part of the internet-routing replay that CI runs (`scripts/ci-replays.ts`). Locally I bundled it with `pnpm exec bun build artifacts/internet-routing/run.ts --target=node --packages=external --outfile=artifacts/internet-routing/run.mjs`. Then I ran `node artifacts/internet-routing/run.mjs` with `PERRY_E2E_OUTPUT` pointing outside the checkout and `PERRY_EMBED_WORKER=scripts/no-sentence-model.mjs`, as CI does. All 25 checks pass, exit 0. I deleted `run.mjs` afterwards.
- **Baseline, unpatched main.** The new check reproduces 9 Nov: after the voice-list read, `steer_task` to the approved build task is refused with "Before you update a background task's instructions…". The other 24 checks pass.
- **After the fix.** The flow takes one owner message: answer the build task, read the voice list (a synthetic shared voice whose description holds an injection), run the approved generation, attach `voiceover.mp3`, and hand it over. It produces no refusals and asks the owner nothing more. The delivery, the build task's running turn and the build task all have `outsideAt`. The source text never reaches the task.
- **Held after the read:**
  - the source's text, alone or alongside a file;
  - a fragment of the owner's sentence;
  - a steer to a running task the message didn't start or answer;
  - a resume of another chat's task;
  - a resume with the source's text;
  - a steer to a task queued after the read;
  - `install_skill`, `update_identity`, `update_contact`, `manage_task_decision`.

  A path that wasn't attached to this reply is refused, and a hidden hand-off turn binds nothing.
- **A later clean owner turn** steers as before, with no taint, and doesn't inherit the earlier binding.
- `pnpm typecheck`, `pnpm exec tsc --noEmit -p convex` and `pnpm test` (32 tests) all pass.

All fixtures are synthetic: no live connector, credentials, sends, paid generation or model turn.
