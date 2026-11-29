# Browser readiness and usability verification

Verified on Windows with installed Chrome 158 on 29 November 2026. The work
extends the maintained browser-verification replay rather than adding a separate
test framework. Its failure inventory was recorded before the acceptance cases.

## Behavior covered

- Observe main-document loads and relevant asynchronous requests before input.
  Debounced searches, failed requests and event streams have bounded waits.
  Native request IDs survive renderer-process handoff without orphaned waits.
  An action navigating an iframe also waits for that selected document's load;
  unrelated child frames cannot clear either its wait or the main-document wait.
- Read and interact with same-origin, cross-origin, nested and scaled frames and
  open shadow roots. Refreshing an observation replaces its numbered references;
  navigation and detach invalidate them. Unreadable or capped frames remain
  explicit in bounded metadata rather than silently appearing complete.
- Keep saved-login authorization tied to the actual origin and current document,
  including after an approval wait. Reject split-document fields and HTTPS
  downgrade. Redact overlapping cookie/password values in one longest-first
  pass, then enforce output limits. A short cookie must not expose a password
  prefix or repeatedly rewrite its replacement marker.
- Connect running Chrome only through the local owner's explicit choice and its
  native bridge. Start paused/private in an inactive owned tab; preserve unrelated
  tabs and foreground focus. Disconnect removes Perry's attachments without
  closing Chrome. Downloads remain in Chrome, outside Perry's Files.
  Perry's import listing/removal actions are unavailable in this mode, so a stale
  import manifest cannot apply local-copy removal semantics to Chrome's cookies.
- Share bounded focus holds between agent input and streamed capture. Ending one
  participant must not disable the other. Cancel and disconnect dispose the
  network listeners, timers, contexts and frame sessions they own.

## Production dashboard journey

The UI replay starts the actual production build with a disposable database and
Chrome profiles. Native pointer and keyboard input exercise desktop and 390px
phone takeover, same-page Resume, retained form input, verification guidance,
the Chrome connection dialog, keyboard trapping/restoration and recoverable
missing-bridge errors. Screenshots are inspected after the run.

The recovery fixture uses a chat-only profile so its asynchronous shutdown does
not contend with the subsequent fixture's separate profile. A synthetic runner
grant then calls the real `/api/backend/http/mcp` route against a cross-process
frame opened through the owner API. It types into that frame and checks that both
production bundles retain the same browser session and tab. This tests the actual
bundled boundary in addition to the native replay's separate-module import.

The fake grant creates one synthetic turn record; no model process or paid API
is started. No real credentials, owner profile, owner database, SMS or protected
site challenge is used.

## Results

### Live Google takeover follow-up

Manual use of the installed dashboard reproduced a stale Google preview on
29 November 2026: typed text reached Google, but its displayed frame remained
unchanged until a viewport resize. Search results loaded without a CAPTCHA in
that session. This is evidence for that session only, not a guarantee about
other sites or Google sessions.

The persistent CDP callback retained the async lease that originally opened
Chrome. Takeover/Resume invalidated that lease, so frame acknowledgements were
silently rejected and Chrome exhausted its unacknowledged-frame buffer. Each
acknowledgement now enters a fresh viewer lease on the captured tab connection.

Navigation can also replace the panel surface before mouse-up. The host now
releases its recorded pointer when the page revision changes, including native
viewport observations. Old coordinates are invalidated before awaiting cleanup;
all old button releases dispatch together, so a delayed acknowledgement cannot
release a newer press. The status now says “Perry has control” instead of
claiming active browsing after a reply has already completed.

The production replay now inspects the displayed image's pixels after seven
successive edits, independently of the remote input value. It failed on edit
one before the fix and passed afterwards. The native HTTP streaming replay
also reproduced the handoff freeze, the navigation-held pointer and both
release-order races before their respective corrections.

Review follow-up reproduced overlapping native viewport observations releasing
a fresh drag. Status now compares the current viewport after the metrics reply.
An injected native release failure also reproduced a false successful status;
that failure now stays visible until recovery, while optional renderer metadata
failures remain tolerated. Reopening waits for the previous Chrome profile to
finish closing, rather than racing its asynchronous shutdown. The native replay
covers these conditions with delayed authentic metrics responses, a rejected
release command on an open socket, and a real close/reopen cycle.

Final follow-up acceptance:

- Native HTTP streaming and pointer lifecycle: **33/33**, including
  ownership handoffs, navigation on press, delayed native acknowledgements,
  concurrent viewport observations, visible release errors, one-action recovery,
  fresh-pointer preservation and complete teardown.
- Final production dashboard build `8545456f-2801-45e6-81db-53a36635bc8c`:
  **44/44**, including seven streamed-pixel edits and desktop/phone recovery;
  no uncaught browser exceptions and disposable home removed.
- Broader native Runtime/MCP browser regression: **128/128**, disposable home
  removed. Existing stream integration: **10/10**.
- Application, Convex and artifact TypeScript checks, code generation and
  production build passed. Existing suite: **44/44**; smoke: **9/9**.
  The two previously recorded media-sync filesystem tracing warnings remain.

The later Windows CI failure was reproduced by slowing native dialog playback
to 0.1: the Connect Chrome button had a 44px layout height, but the still-opening
dialog's 0.97 scale produced a 42.68px rendered height. The replay now waits for
Base UI's starting attribute to clear and native animations to finish before
measuring. The minimum remains 44px; no rounding tolerance or fixed sleep was
introduced. CI exercises the slowed transition; the default reduced-motion
journey remains available. Both journeys pass **44/44**. Reports record both
opening and settled geometry, and reopened-dialog screenshots also wait for
native animation completion. Before/after evidence is preserved outside the
repository in `perry-pr398-dialog-20261129`.
Artifact upload also skips the task-browser journey when an earlier failure
prevented it from running.

A later review found that a delayed native metrics response can outlive its
viewer lease during takeover. The status path now uses the existing lease
assertion before changing viewport or pointer state, and rejects metrics from
a tab that is no longer current. Returned viewport metadata is refreshed from
current state. Both takeover and tab-switch races reproduced before their
corrections; genuine native release errors still require recovery. Native
reports are preserved in `perry-pr398-lease-20261129` outside the repository.

Release failures are now recorded only while their captured tab remains
current. The generic connection-error fallback follows the same rule. A shared
control-state projection returns the actual closed or replacement state without
retaining metadata from the obsolete observation. The native replay reproduced
late release rejections after real close/reopen operations, then verified both
those cases and delayed native HTTP target-list failures. Same-browser release
failures remain visible. Reports, teardown and dashboard screenshots are in
`perry-pr398-release-error-20261129`; all homes from this round were removed.

Repeat the production dashboard command in this document and the native stream replay:

```powershell
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/computer-control/stream-reconnect.mjs node_modules/.cache/browser-stream-current
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/browser-verification/ui.mjs node_modules/.cache/browser-dialog-current --slow-dialog
```

The maintained replays remain in the repository. Disposable Perry homes,
databases and browser processes were removed. Automatic approval review rejected deletion
of the ten follow-up output folders in `node_modules/.cache` as “blocked by
policy”; no alternative deletion mechanism was attempted. They are
`preview-refresh-before`, `preview-native-before`, `preview-native-ack-only`,
`preview-native-after`, `preview-refresh-after`, `preview-browser-regression`,
`preview-release-order-before`, `preview-native-final`,
`preview-native-acceptance` and `preview-dashboard-final`. This document retains
the reproducible acceptance record.

The review replay's closed viewer profile at
`W:/motionclip-storage-513/temp/perry-e2e-profile-rf9FSR` also remains: no Chrome
process references it, but automatic approval review rejected its verified-path
removal as “blocked by policy.” Review reports and inspected desktop/phone
screenshots are preserved outside the repository in
`perry-pr398-review-20261129`.
The same review blocked removal of the seven new cache output directories:
`preview-status-review-before`, `preview-status-review-after`,
`preview-status-review-final`, `preview-status-review-recovery`,
`preview-status-native-regression`, `preview-status-native-final` and
`preview-status-dashboard-final`. No alternate deletion was attempted.

The dialog follow-up retained its seven cache directories after the same
approval-review rejection: `pr398-ci-failure`, `pr398-dialog-before`,
`pr398-dialog-after`, `pr398-dialog-reduced-motion`, `pr398-dialog-slow-final`,
`pr398-dialog-reduced-final` and `pr398-dialog-acceptance`. Its closed viewer
profiles under `W:/motionclip-storage-513/temp` are
`perry-e2e-profile-{fwGjrE,lrNrQ1,DRwdpH}`. One replay passed every UI check but
Windows denied removal of `perry-browser-verification-ui-pAqj6k`; its report is
retained as `teardown-failure.json`. No Chrome process referenced those paths
before the rejected removal. A fresh slowed-animation replay using an isolated
local temp directory completed with its home removed and exit code zero.

### Original PR #397 verification

- Native Runtime/MCP acceptance after review: **128/128**, disposable home
  removed, no cleanup errors. Report:
  `perry-browser-frames-20261129/pr397-review-final/result.json`.
- Final Chrome import-management guard: **6/6** focused native checks after
  reproducing three failures before the fix. Both rejected actions leave the
  synthetic owner cookie and stale Perry manifest unchanged; Full Access, idle
  ownership and disconnect still pass. Report:
  `perry-browser-frames-20261129/chrome-session-after/result.json`. The maintained
  full replay includes these three additional acceptance cases for future runs.
- Rebuilt production dashboard: **37/37**, disposable Perry home removed, no
  uncaught browser exceptions. Build `d4ca7d8f-3907-472d-be72-419432aa5272`;
  report: `perry-browser-usability-20261129/pr397-review-dashboard/result.json`.
  Its separate viewer-profile cleanup exception is recorded below.
- Separate running-Chrome lifecycle acceptance: **22/22**. See its linked report
  below for the exact isolation and consent limits.
- CI stream integration: **10/10** after updating its in-memory browser host to
  implement the focus-hold API. Existing stream/backpressure/identity assertions
  remain, with additional acquisition/release checks. The missing
  `retainBrowserFocus` export failure was reproduced locally before correction.
- `pnpm codegen`, application/Convex/artifact TypeScript checks, `pnpm build`,
  the existing 44-test suite and nine smoke checks passed. No unit tests were
  added. Browser acceptance comes from the native and dashboard journeys above.
  The final production build includes the review corrections below.

The selected-frame image case was reproduced before correction, then passed for
both same-origin and cross-process frames, with an unrelated fast nested frame
that must not prematurely finish the wait. An overlapping short cookie/password
redaction failure was also reproduced before its single-pass correction.

## Review corrections

Credential extraction includes a numeric lookahead long enough to complete a
match crossing each raw source boundary. Redaction stays on the host and emits
only the original source prefix, so earlier replacements cannot pull an unsafe
tail into view. Overlapping matches merge before normalization and output caps.
Each frame is scrubbed before combined text is capped. Perry's imported password
values are covered in both snapshots and approval descriptions; backend document URLs
and origins remain raw for authorization.

Readiness prunes sibling requests once an action frame is known, preserves
relevant native request IDs across renderer handoff, and observes child requests
when loading a new top-level page. Native regressions also cover late visibility
reads, shared-focus cancellation, pending connection status, and peer profile
selection/transfer without detaching Chrome.

Frame-controller shutdown disables native auto-attach before removing its
handler; replacement waits for that shutdown. A stale concurrent agent lease is
rejected, while a fresh request succeeds. Hidden ancestors exclude their frames.
Mutation recovery requires actual wire dispatch and never suppresses an explicit
renderer guard rejection; successful input-triggered navigation still works.

The import replay waits for streamed browser state before checking its Chrome
choice. The PowerShell replay examples below use distinct valid output paths.

The latest dashboard replay removed its disposable Perry home. Its separate
viewer profile at `W:/motionclip-storage-513/temp/perry-e2e-profile-AnaYFz` remains:
no Chrome process references it, but automatic approval review rejected its
verified-path recursive removal as “blocked by policy.” No alternate deletion
mechanism was attempted. The linked running-Chrome report records the earlier
separate synthetic-profile cleanup exception.

## Repeat

```powershell
pnpm build
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/browser-verification/run.mjs node_modules/.cache/browser-final-current
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/browser-verification/ui.mjs node_modules/.cache/browser-dashboard
```

The reports contain individual checks and cleanup results. The existing replay,
failure inventory and historical baseline modes remain available. New disposable
one-off probe scripts were removed after use; review evidence is outside the
repository in the task's `perry-browser-usability-20261129` artifact bundle.

The separate running-Chrome lifecycle result and cleanup exception are recorded
in [verification-running-chrome.md](verification-running-chrome.md). Aside's
installed-code findings and controlled signal samples are documented in
[aside-browser-signals.md](aside-browser-signals.md).

## Limits

Acceptance on app.instinct.com, authenticated Aside agent behavior, native TLS
fingerprints, macOS and Linux were not verified. These changes improve browser
correctness and session choice; they do not guarantee acceptance by every site's
bot policy. The Aside user-tab probe is not an agent-mode comparison.

The production build has two existing dynamic-filesystem tracing warnings in
`server/sync/engine.ts`, at the media cache lookup paths. No dependency was added.
