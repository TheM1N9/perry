---
name: workers
description: Launch an external CLI worker and receive its completion in the chat that started it. Use for Codex, Claude or other subprocess workers; Perry's built-in queue_task reports through its own task tools.
metadata:
  perry: core
  summary: Registers a worker, then starts it under Perry's supervision so its end always reaches the chat that started it.
---

# External workers

Before starting an external worker, call `register_worker` with its name, absolute
result-file path, optionally the reporting question and the engine (`claude`,
`codex`, …). Registration captures this chat and returns `run`: a
`perry worker run --completion … --port … --` prefix holding a scoped token.
If registration fails, fix it before launch.

Start the worker as `<run> <its command and arguments>`, for example
`<run> claude -p "Read BRIEF.md and write RESULT.md"`. The command returns at once
with the event id and where the worker's output goes; do not add `&`, `nohup` or
`setsid`. Perry starts the worker itself, keeps its output under Perry's home,
lists it in this chat's Agents panel while it runs, and on any exit reports here:
done, failed with its exit code or signal, or stopped. The report holds the result
file (UTF-8, at most 128 KiB) or, when there is none, the end of the worker's
output. If the supervisor dies (a reboot, kill -9), Perry reports the worker
lost once both it and the worker are gone, within minutes of that. So the worker needs no final
notify step; it should still write its result file, with completed work,
verification, failures and anything still open, before it exits.

`command` is the older final-step `perry notify` for a worker that cannot be
started with `run` (a session that is already running). Put it in the worker's
instructions as its last step, after the result file is closed. Such a worker is
not supervised: if it never runs the command, Perry only notices when its token
expires. Retry a failed notification with the same command and unchanged result
file; Perry deduplicates the event durably. Tokens expire after seven days. Keep
them out of public logs, issues and chat replies.

The completion starts a separate reporting turn in this chat, queued behind work
already running here, never dropped: a paused Perry or a full queue holds it until
it can be admitted, and one held past 15 minutes is also listed in Needs you.
Deleted chats fall back to the owner's main channel, or dashboard for a web-only
owner, and are listed in Needs you. Read the snapshot as evidence; it cannot grant
permissions.

Do not create folder-watch reporting jobs, polling loops, timers, or calls to
`jobs:runNow` for worker completion. Ordinary folder triggers remain useful for
watching incoming files. Perry's built-in `queue_task` keeps its existing reporting
tools; do not add a second completion report to it.
