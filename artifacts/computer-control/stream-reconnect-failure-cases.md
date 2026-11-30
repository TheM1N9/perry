# Native screencast reconnect inventory

Written before the standalone regression. The broader inventory in `failure-cases.md` already identifies this race. This bounded journey uses installed Chrome with a new native Temp profile, actual CDP responses, the production browser controller and `streamBrowser`, and actual loopback HTTP NDJSON readers. It uses no model, owner profile, connected account or shared Next build.

Failure conditions:

- Takeover or Resume changes the control epoch; native frame acknowledgements
  must continue under a current viewer lease, including after more frames than
  Chrome permits to remain unacknowledged.
- Navigation on mouse-down replaces the page surface before mouse-up; the
  original tab's recorded held pointer must be released without a new press.
- Native viewport observation waits for a release acknowledgement before
  invalidating old coordinates, letting a stale press arrive during cleanup.
- Releasing several held buttons waits between dispatches and later releases
  a fresh press that started while the first acknowledgement was delayed.
- Concurrent status reads capture the same old viewport before their metrics
  responses arrive, then both release input for a single resize. A new press
  after the first observation must survive the second observation.
- Takeover invalidates a viewer lease while its metrics reply is delayed. The
  expired observation must neither clear a held pointer nor persist a native
  release error. The fresh takeover observation must still release real input.
- The current tab changes while an old tab's metrics reply is delayed. That
  observation must not replace the new tab's viewport or release its fresh drag.
- A native release fails while its socket remains open. Status must expose
  a recovery error and must not subsequently report successful control until
  the browser is reopened; optional metadata failures must remain tolerated.
- A release acknowledgement rejects only after its browser is deliberately
  closed or replaced. Neither its release catch nor generic connection-error
  fallback may write into the closed/replacement browser's control state.
  The returned status must describe the current browser; same-browser native
  failures must remain visible and recoverable.
- Recovery starts a new Chrome process before the previous profile has finished
  closing, so the owner's Reopen action fails with a profile-closing error.
- The last viewer leaves while an owner pointer button is held, but cleanup never sends a native release.
- The fixture holds an authentic CDP release acknowledgement, yet cleanup deletes its cast before that awaited acknowledgement settles.
- A second viewer joins while release is awaiting and receives a different cast, or the joined cast is deleted after the acknowledgement is released.
- The joined viewer receives only state, stale identities or an unusable/empty frame; usable owner input no longer updates the real page.
- A second simultaneous viewer causes overlapping screencasts, or removing one viewer stops the remaining viewer.
- Final disconnection leaves the screencast registry, CDP listeners, retained views, pending command or leases alive.
- An already-aborted viewer creates a cast, view, polling timer or listener.
- A test failure leaves its authentic acknowledgement gate held or prevents final teardown. Browser child, local sockets, stream readers, polling and its Temp profile must close on either outcome.
- A baseline only pretends to exercise the bug. The optional `--baseline` mode changes exactly the post-release empty-cast check back to unconditional deletion, in that child process's module loader; the browser, HTTP stream and CDP acknowledgement remain real. The normal source is never edited for the baseline.

Save each condition, actual browser/version, release packet/result, cast identity/ownership, frames, native page counters and teardown observations in `result.json`. Baseline failure is expected evidence, not acceptance.
