# ux-data

What a person must never notice about Perry's server: a double tap, two devices answering at once, an answer lost
on the way, the server being busy, and a restart. One run, one result file.

```sh
bun artifacts/ux-data/run.ts <outDir> <label>
```

It runs Perry's real functions over SQLite on a throwaway home (`node_modules/.cache/perry-ux-data`, removed at the
end) behind the real route handlers (`app/api/backend/call`, `app/api/backend/events`) on a real HTTP server on
127.0.0.1. The apps are real `BackendClient`s (`client/backend.ts`) using fetch over TCP. A small TCP proxy in front
of the server lets a chosen request through and then cuts the connection before its answer reaches the client.
No network beyond 127.0.0.1, no Chrome, no build.

Checks, each a pass or fail in `<outDir>/<label>.json`:

| check | what it proves |
|---|---|
| double send | the same message sent twice at once (one `requestId`) is one turn and one receipt |
| lost answer | a send whose answer is cut off is retried by the client (`idempotent: true`) and is still one turn; without it, the client says "could not confirm" and `sendReceipt` shows it saved |
| double approve | a phone and a desktop app approve one request at once: one goes through, the other is told "Answered on Mani's iPhone: approved.", and the winner's retry is still a yes; Recent requests name the device |
| conflicting answers | approve on one device, decline on another: the first stands, the second is told who |
| ten phones | ten phones watch a 100k reply stream in 200 chunks: no client is ever answered 429, and every phone ends with exactly the reply text (the deltas add up) |
| freshness | a query's answer carries `now`, `at` and `etag` |
| cold start | three runs, in a child process each, of the backend as `server/index.ts` starts it on a 5,000-chat home: how long `startBackend` takes, how long a client that asks while it starts waits, and the first answers after |

It runs unchanged on main, where the checks main can't pass fail: that is the "before".
