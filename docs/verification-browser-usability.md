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

- Native Runtime/MCP acceptance: **99/99**, disposable home removed, no cleanup
  errors. Report: `perry-browser-frames-20261129/accepted/result.json`.
- Final Chrome import-management guard: **6/6** focused native checks after
  reproducing three failures before the fix. Both rejected actions leave the
  synthetic owner cookie and stale Perry manifest unchanged; Full Access, idle
  ownership and disconnect still pass. Report:
  `perry-browser-frames-20261129/chrome-session-after/result.json`. The maintained
  full replay includes these three additional acceptance cases for future runs.
- Rebuilt production dashboard: **37/37**, disposable home removed, no uncaught
  browser exceptions. Build `8fbd7a24-c65e-4d9b-b0c0-94b2b06ea373`; report:
  `perry-browser-usability-20261129/dashboard-release/result.json`.
- Separate running-Chrome lifecycle acceptance: **22/22**. See its linked report
  below for the exact isolation and consent limits.
- CI stream integration: **10/10** after updating its in-memory browser host to
  implement the focus-hold API. Existing stream/backpressure/identity assertions
  remain, with additional acquisition/release checks. The missing
  `retainBrowserFocus` export failure was reproduced locally before correction.
- `pnpm codegen`, application/Convex/artifact TypeScript checks, `pnpm build`,
  the existing 44-test suite and nine smoke checks passed. No unit tests were
  added. Browser acceptance comes from the native and dashboard journeys above.
  The final production build, including the import-management guard, is
  `62e23774-78c3-413b-89ea-c465030272e3`.

The selected-frame image case was reproduced before correction, then passed for
both same-origin and cross-process frames, with an unrelated fast nested frame
that must not prematurely finish the wait. An overlapping short cookie/password
redaction failure was also reproduced before its single-pass correction.

## Repeat

```powershell
pnpm build
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/browser-verification/run.mjs <disposable-output-directory>
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/browser-verification/ui.mjs <disposable-output-directory>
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
