# Worker completion webhooks

External workers report completion directly to Perry. No job id or reporting
timer is needed. In a Perry chat, call `register_worker` before launching a worker.
Give it the worker name, absolute result path, optional `ask` and `engine`. It
returns `run`, a supervised launch prefix, and `command`, the older final-step
notification.

## Supervised workers (`perry worker run`)

Start the worker with the returned prefix, its own command after `--`:

```sh
perry worker run --completion <encoded-registration> --port 7377 -- claude -p "Read BRIEF.md and write RESULT.md"
```

From a terminal on Perry's computer, the same with the dashboard key, registering
on the way:

```sh
perry worker run --name 'Build checks' --result /work/RESULT.md --chat '<conversationId>' -- ./check.sh
```

It returns as soon as the supervisor says it has started the command, and prints
the event id, the supervisor's pid and where the worker's output goes
(`~/.perry/workers/<event>/log`). If no supervisor starts (a refused
`systemd-run` falls back to a plain start first), it exits non-zero and the chat
is told at once that the worker failed, rather than at its token's expiry. A detached supervisor
starts the command in its own process group and waits on its exit event; it
costs nothing while the worker works but a heartbeat of about 120 bytes a
minute. On any exit it posts the completion itself:

| How it ended | Reported as |
| --- | --- |
| exit 0 | done |
| non-zero exit, a signal (including `kill -9` of the worker), could not start | failed, with the exit code or signal |
| the supervisor got SIGTERM, SIGINT or SIGHUP | stopped (the worker's process group is sent SIGTERM) |
| the supervisor itself is gone (killed, out of memory, a reboot) | lost, found by Perry's sweep |

The report carries the result file (first 128 KiB) or, when there is none, the
last 16 KiB of the worker's output. Before posting, the supervisor writes
`exit.json` beside the output; it retries until Perry has the report (through a
Perry restart or a sleeping computer) or the token expires.

### Liveness

The sweep runs once at Perry's start and then only while a worker runs, as one
scheduled call at the next deadline: nothing runs when no worker does. A worker
is lost when its heartbeat is older than 150 s (2.5 beats) **and** neither its
supervisor's pid nor the worker's is alive on this computer (or they started
before this boot). A killed supervisor whose worker still runs is reported when
the worker ends, with what it left. A stale
heartbeat alone is never death: a sleeping computer stops Perry and the
supervisor together. A worker on another synced computer is judged by the
computer acting as main, once its heartbeat has not synced for 30 minutes. When
the supervisor left `exit.json`, the sweep delivers that outcome instead of
"lost", with the result file or the end of the output.

The windows come from the owner's history (artifacts/children-lifecycle/study.txt):
workers ran 14.9 min at p50, 8.3 h at p99 and 14.5 h at most, so there is no
limit on how long one runs; the parent's follow-up turn started at most 7.5 min
after a worker's event, so a dead supervisor is reported within 3.5 min.

The chat's Agents panel lists every worker whose origin is that chat: queued
(registered, not started), working, completed, failed, lost, stopped, or Needs
you while its report has not reached the chat.

## Delivery

Perry saves each completion first, idempotent by event id, then admits it to the
parent chat as a hidden turn (queued behind a busy parent, or joining its running
turn). A paused Perry holds it until resume; a full queue or an unavailable chat
is retried with backoff (4 s doubling to 60 s), and one not admitted after 15
minutes is also listed in Needs you. A deleted parent gets it in the owner's main
chat, also listed in Needs you; so does a report its parent never answered (the
owner stopped the chat with the report still in its queue, then deleted it). The worker's own `perry notify` and its
supervisor's exit report for the same event are one report, not two.

## Final-step notification (unsupervised)

For a worker that cannot be started with `run` (a session already running),
append `command` as its last step, after closing the result file. Such a worker
is not supervised: Perry does not know its pid, and if it never runs the command
it is reported lost only when its token expires.

```powershell
perry worker register --name 'Build checks' --result 'W:\work\RESULT.md' --chat '<conversationId>'
```

It prints JSON with `run`, `command`, `eventId`, `token` and `expiresAt`. Run the
returned command exactly. It has this form:

```powershell
perry notify --completion <encoded-registration> --port 7377
```

The encoded registration contains the name, result path, question, event id and
token as base64url JSON. This protects arguments from shell parsing, including
Windows' `.cmd` launcher; it is not encryption. Never edit or override it.
Registration refuses a generated command longer than 7,000 characters before
saving anything. Shorten the name, result path or reporting question in that case.

The token expires after seven days and only submits that registered completion,
with its name, path, reporting question and destination. Perry stores its SHA-256
hash, not the token. The token cannot register workers or call the admin API.
Treat the command as a credential; do not paste it into issues or public logs.

The CLI reads up to 128 KiB of UTF-8 result text and POSTs its snapshot and path to
`/api/workers/notify`. The file may contain a failure report. Missing files,
directories and oversized results exit nonzero. No file is silently truncated.
The server never opens an arbitrary file named by an HTTP client.

For a local, trusted terminal, this also works with the installed dashboard key:

```powershell
perry notify --name 'Build checks' --result 'W:\work\RESULT.md' --ask 'Summarize the checks and remaining failures' --chat '<conversationId>'
```

`--chat` is optional and only applies to dashboard-key calls. Without it Perry
uses the owner's main messaging channel, or the dashboard when none is paired.
Scoped commands capture the chat at registration and cannot change it. A deleted
origin uses the same fallback. Task/job origins resolve to the owner's chat.

Perry records the event, then reserves a turn and schedules immediate preparation
through its persistent SQLite scheduler (see Delivery above). A busy chat queues
this report separately; a paused Perry or full chat queue holds it, saved, until
it can be admitted. The CLI retries transient HTTP/network failures up to five
times with the same payload. If it exits nonzero, retry the identical command
later. There is no background polling or reporting job.

Explicit `--event <id>` values remain idempotent across server/CLI restarts.
Dashboard-key calls without `--event` derive a stable id from the worker name,
path, question, destination and result text. Use a new event id for a later
completion with otherwise identical data. Reusing an accepted id with different
data returns 409. An accepted event is not rerun automatically if its model turn
later fails; inspect the turn error in the chat and request a retry there.

The result reaches Perry as outside evidence, alongside the instruction to read
it and report what was done, verified, and still open. It carries no authority to
perform new external actions. An HTTP success confirms durable admission, not
that an engine has already finished its reply.

Both HTTP routes reject cross-site browser requests and bound request bodies.
`POST /api/workers/register` accepts `name`, `result`, optional `ask`, `chat` and `engine`,
authenticated by `x-perry-key`. `POST /api/workers/beat` accepts `eventId`, `pid`,
`host`, `startedAt`, optional `childPid` and `engine`, with the scoped token only. `POST /api/workers/notify` accepts `name`,
`result`, `text`, `eventId`, optional `ask`, `chat`, and from a supervisor `outcome`,
`exitCode` and `signal`, authenticated by `x-perry-key`
or `Authorization: Bearer <scoped token>`. CLI traffic uses loopback HTTP;
`--port` selects a nondefault local port.

Repeat the regression with Node 22.16 or newer (not 23) and Bun installed:

```powershell
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/worker-webhook/run.mjs <disposable-output-directory>
```

It writes `result.json` after exercising HTTP, CLI subprocesses, SQLite and durable
turn reservations. It does not call a paid model. See the failure cases alongside
the replay for its coverage and limits.
