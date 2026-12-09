# Break it

The phone app, the desktop app and Perry, used the way people use them and abused the way people abuse them.
[`scenarios.md`](scenarios.md) is the catalogue: each scenario, what should happen, and the bugs the last run found.
`run.ts` drives the ones a computer can drive, end to end, with faults injected between the apps and Perry.

```bash
pnpm build
pnpm --dir mobile install && pnpm --dir pet install
bun artifacts/break-it/run.ts /tmp/perry-break-it          # PERRY_E2E_XVFB=/path/to/Xvfb if it is not on PATH
BREAK_ONLY=B16,B17 bun artifacts/break-it/run.ts /tmp/x     # only some
```

One fresh production Perry (temporary `PERRY_HOME`, a spare port, the real runner driving the fake Grok agent),
the phone app's web export in headless Chrome, and the desktop app on a display of its own, as in
[`../apps-integration`](../apps-integration/README.md), whose helpers it reuses. No model is called and nothing
touches your own Perry. Without Linux, Xvfb and `dbus-daemon` (or with `PERRY_E2E_NO_DESKTOP=1`) the desktop
scenarios are skipped. Like the other desktop checks, it refuses a checkout with a `.env.local`.

The output folder gets `summary.txt` (one line per scenario), `result.json` (each scenario's status, what it measured
and, for a failure, the phone's screen text) and screenshots. Each line's status:

- `pass`: it behaved as scenarios.md expects.
- `FAIL`: it did not, and nobody knows why yet. The exit code is 1.
- `known`: it did not, and the bug is written up in scenarios.md and handed to the area that owns it. It doesn't
  fail the run. Once that bug is fixed the scenario passes, and the line says the bug no longer shows.
- `skipped`: the desktop isn't available here.

## The faults

Everything between the apps and Perry goes through one proxy, at the addresses the pairing QR names (the phone's
network) and at a second address (the paired desktop app's). A scenario can, per function or address:

- delay an answer (`delay`), or never send one (`hang`);
- let Perry answer and drop the connection after the headers (`cut`), or before any of it (`lost`: a write that
  happened, with its answer lost);
- answer in Perry's place with a captive portal's page (`html`), half a JSON body (`badjson`) or any status;
- take the phone off the network (`goOffline`), cutting its event stream and every call;
- cut the event streams (`cutStreams`).

Beyond the proxy, scenarios kill Perry's server with SIGKILL and start it again, make its storage folder
unwritable (a full disk, as far as Perry can tell), hold every one of the server's 32 change-stream places,
shift the phone's clock and timezone, reload the phone's page mid-send (the app killed), and pair extra phones
and laptops through the API.

Long replies come from the fake agent's `BIG <lines>` (`../engine-acp/fake-agent.ts`).

## Not driven here

Real push delivery, the native camera, the iOS local-network prompt, a call interrupting a recording, and two
Perry computers syncing. scenarios.md marks each "not run" and says why.
