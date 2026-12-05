# perf-server

What the phone and desktop apps cost Perry's server: per call, and per change across ten connected phones.

```sh
bun artifacts/perf-server/run.ts <outDir> <label> [--chats 1,100,5000] [--quick]
```

Everything runs in one process on a throwaway home (`node_modules/.cache/perry-perf-server`, removed at the end):
Perry's real functions over SQLite, called through the real route handlers (`app/api/backend/call`, `app/api/backend/events`),
so device-key auth, the session check, admission and JSON encoding are counted. Ten paired phones are real
`BackendClient`s (`client/backend.ts`) whose fetch goes straight to those handlers, each with what the phone keeps
mounted (chat list, the Board, an open long chat and its stream).

Seeded per chat count: the chats (one run each, a task for one in five), 50 pending approvals, 10 phones, and a long
chat of 2,000 messages and 1,000 finished turns, each keeping its ~40 kB of instructions as `convex/brain.ts` stores them.

It prints and writes `<outDir>/<label>.json`:

- per call: p50/p99 wall ms, CPU ms, SQL statements and rows read, response bytes, each with the function actually
  run (every table is announced changed before each call, so answers shared between devices can't hide the cost),
  then `unchangedP50Ms`/`unchangedP99Ms`: the same call again with nothing changed, as a second device gets it;
- one message sent from a phone: the calls, statements, rows and bytes of the ten phones' refetches (also per phone),
  how many were refused by admission (429), and, where the server shares answers (server/query-share.ts), how many
  were run, handed out again, answered `same`, or sent as a patch;
- a 100k-character reply streamed in 200 chunks: the same, over the whole stream;
- heap after each round of a soak of repeated streams, which must stay flat.

The per-call loops move the process clock on a minute every 2,900 calls, past admission's 3,000-a-minute budget;
each phone scenario starts on a fresh minute so its 429s are real.

Run it on main for a baseline and on a branch for the change; compare the two JSON files. Run it through the
memory gate on the shared PC.
