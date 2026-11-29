# Computer-control audit

The later Full-access permission symptom and its repair are documented in
[`full-access.md`](full-access.md).

Four reproduced browser-control bugs:

1. A browser call already waiting for approval could execute after chat Stop.
   MCP cancellation covered internet reads only. Browser calls now observe
   turn cancellation, request abort, Stop and global Pause, including while
   waiting for approval, CDP responses and navigation. Interrupted approval
   requests expire and cannot be approved later. Cancellation stops loading
   only in the affected chat while preserving another chat and owner takeover.
2. A fresh page snapshot could reassign element numbers while returning the
   same identity. An old ref could click a different button. Each observation
   now advances the revision; navigation during observation rejects the result.
3. Manual ArrowLeft, Delete and Ctrl+A did not perform their editing actions.
   The panel now forwards the physical event's numeric key code through the
   validated protocol to Chromium's `windowsVirtualKeyCode` parameter.
4. Manual typing queued before a tab switch selected its destination when the
   queue drained, putting text in the new tab. Queued keys and coalesced scrolls
   now retain their original identity and are dropped when that page changes.
   Closing the panel aborts pending control requests and invalidates its state.

Load-wait listeners and timers now tear down on normal completion and abort;
pending CDP commands remove their abort listeners and timeouts when settled.

## Verification

These bugs were reproduced and verified by an end-to-end replay, since removed;
see git history. `artifacts/parallel-sessions/run.ts` still runs in CI.

The replay used real Runtime/SQLite handlers, real MCP HTTP dispatch, actual
approval/Stop/Pause mutations, a real Chromium process, and a loopback web page.
For the queued-input journey it replayed the production panel's `manual` function
against the real browser host. It did not mount the entire React dashboard.
External Node fetches were blocked; the scheduler stayed stopped and no native
model, account or service ran.

It recorded five initial failing checks, then one more queued-input failure
after the first fixes, and 22 passing checks at the end. The original failure
inventory also lists launch/restart, retained browser-state maps and downloads,
and desktop/native-app paths; those were not covered by these journeys.

Protocol reference reviewed:
[CDP Input.dispatchKeyEvent](https://chromedevtools.github.io/devtools-protocol/tot/Input/#method-dispatchKeyEvent).

## PR review regressions

The replay had 22 control checks. Before the fix it failed three of them with a
deliberately unanswered Stop command. Cleanup now waits
at most one second; an unresponsive host is retired and left paused with a
recovery error before the action lock is released. Reopening creates a new
generation, so the old command cannot interrupt later actions.

The approval replay, also since removed, had 41 checks. Scope JSON is shown first and must fit the
800 characters displayed on every approval surface; only explanatory reasons
may be shortened. Oversized/missing scopes decline before an approval is created,
and backend validation rejects oversized details. Four scope-display checks
failed before the fix.

The replay's `--fail-setup=imports` and `--fail-setup=runtime` modes failed during
fixture initialization, returned exit code 1 promptly and wrote failure evidence
with `teardown.serverClosed: true`.
