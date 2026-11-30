# Browser verification failure inventory

Written before the maintained replay and production changes. The replay uses Perry's real browser library, native SQLite Runtime, authenticated MCP endpoint and owner control API against a local synthetic site. No real CAPTCHA, account, SMS, owner browser profile or paid model is used.

## Live takeover preview acceptance

- Chrome delivers screencast callbacks in the async context that opened its
  socket. Takeover or Resume changes the control epoch and must not make frame
  acknowledgements fail silently or exhaust Chrome's pending-frame buffer.
- Typed characters reach the remote page while its displayed image remains
  stale. Verify actual streamed pixels after more than three successive edits,
  without navigation, resizing, reopening the panel or restarting the cast.
- Cancelling a viewer while a frame acknowledgement is pending must not send
  commands to a later tab or leave a capture, focus hold or viewer registered.
- A pointer held across navigation or a viewport revision must be released on
  its original tab; stale cleanup must never release a newer user's press.

## PR #397 review acceptance

- A visibility query returns after an owner action starts, its epoch changes, or
  its tab disconnects, and incorrectly switches the active tab.
- Cancelling the first focus holder rejects a shared enable command needed by
  another viewer, or one holder's cleanup disables the surviving hold.
- Status during Chrome attachment records a null identity and brings the new
  inactive tab to the foreground.
- A peer Perry-profile transfer detaches an unrelated running-Chrome session.
- Sibling-frame polling keeps an unrelated completed click waiting until the
  deadline. Initial frame loading and relevant requests across process swaps
  must still be observed.
- Preparation aborts after sending auto-attach, and a subsequently created iframe
  stays paused after its controller stops.
- A challenge inside an iframe under an opacity-zero ancestor enters observations
  or blocks a visible form submission.
- A renderer swap before select-node resolution finishes is reported as a
  successful choice although no mutation was sent; a post-input swap must still
  be recoverable.
- A native renderer response explicitly rejects a hidden or changed element,
  but an intervening process swap turns that known guard failure into success.
- Concurrent adapter shutdown invalidates an old agent lease; a replacement
  viewer must wait for native auto-attach teardown and a fresh agent look works.
- A long cookie or password echoed at a label, link, title or text cap leaks a
  recognizable prefix because extraction clips the value before redaction.
  Check all output caps and cross-frame combined-text boundaries after scrubbing.
- A short cookie starts before and overlaps a longer credential, so replacing
  it hides the longer match's first character but exposes the remaining secret.

## Existing readiness and embedded-page acceptance

- An explicitly connected Chrome session silently changes to Perry's profile
  after the owned-browser idle timeout, or preserving Chrome disables owned
  browser idle cleanup. Closing the connection must leave its synthetic owner
  Chrome process and unrelated page usable.
- A stale Perry import manifest is presented as running Chrome's session list,
  or Remove imported session deletes a real Chrome cookie while claiming that
  only Perry's local copy changed. Both import-management actions must reject
  Chrome mode and preserve the synthetic owner cookie and Perry manifest.
- The production owner-browser API and HTTP MCP route use separate bundled
  module instances and cannot share the live iframe adapter or references.

- A page starts a fetch while opening, or a button starts an asynchronous update,
  and Perry observes the loading placeholder instead of the result.
- A failed request keeps the action waiting after the page shows its error.
- A non-navigation action acquires the full navigation timeout.
- A continuous request, telemetry, or an event stream prevents any result.
- An iframe load finishes before the main page and prematurely ends its wait.
- A selected iframe navigation returns its fast HTML before a slow image's
  onload updates the page, while unrelated iframe load events clear its wait.
- A fast same-origin iframe stops loading while the main document still awaits
  an image; the image's load handler and final page state must be observed.
- A button or search input schedules a request after a 650ms debounce and Perry
  returns during the gap before that request starts.
- Cancellation, tab closure or a failed action leaves a network listener or timer.
- A control inside an iframe or open shadow root is absent from observations.
- Identical control labels in different frames cause an action in the wrong document.
- A detached/navigated frame retains an actionable old reference.
- A frame's origin is confused with its parent when authorizing a saved login;
  username/password fields are split across different sites or documents.
- Frame verification is omitted before a submit, or cookie/secret redaction
  omits credentials from embedded origins.
- A nested, bordered or CSS-scaled frame receives an incorrectly translated click.
- A frame login fills a username in its parent or another frame before rejecting
  the password field; approval waits permit a later frame navigation.
- A password input's current value becomes an element or approval label.
- Cross-process frame sessions or native remote object handles survive detach,
  replacement observations or closing the browser.
- A second server-module import loses the existing live tab's frame adapter,
  duplicates target sessions/listeners, or leaves the shared adapter after close.

Fixtures use the authenticated MCP tool and real Chrome with disposable profiles.
Each run records incremental checks and teardown in result.json.

- An agent conversation launches headless although the local desktop can show a regular browser.
- Explicit `PERRY_BROWSER_HEADED=0/1` or an explicit panel-only choice is ignored.
- A public reader silently changes its launch mode or borrows an owner's profile.
- An automatically opened desktop browser retains a profile indefinitely after the agent stops using it.
- A scheduled idle close acts after the owner takes control or closes a newer browser generation.
- A known failed site check is returned as ordinary page text instead of structured verification status.
- A normal article mentioning Cloudflare, a hidden widget, or an already solved widget is falsely reported as blocked.
- A checking widget never clears in a later observation after the synthetic site produces its token.
- A visible failed check with a rejected or stale response token is incorrectly treated as solved.
- Failed or required checks still permit agent form submissions, while Retry or normal field entry is incorrectly disabled.
- A checking widget that defers execution until form submission is blocked indefinitely before it can start.
- A visible Cloudflare iframe with no parent verification text is missed because its cross-origin contents cannot be read.
- Saved-login sign-in bypasses the submit guard or reveals a vault secret before rejecting a failed site check.
- Explicit saved-login `submit:false` cannot fill a failed-check form, submits it anyway, or exposes the saved password in a snapshot.
- A page that becomes verification-failed while a submission awaits approval is submitted after approval without rechecking the live page.
- An image input submits a blocked form because it is not classified as a native submit control.
- A button changes from a non-submit control to a submit control while approval is pending, bypassing a stale submission classification without changing browser identity.
- Tokens, cookie values or private entered field values leak into challenge status.
- Host status and MCP snapshots disagree about the current verification state.
- Owner takeover/reply completion discards the same page, entered form values or browser session.
- Old identities or stopped turns can still click after recovery; owner takeover is bypassed.
- Browser failure is confused with a site challenge, hiding an actual disconnect.
- A failed assertion leaves Chrome, an HTTP server, timers, a synthetic database or a temporary profile running.
- A dialog's initial scale or active opening transition is mistaken for the
  settled touch-target size. Wait for Base UI's starting style and native
  animations to finish, then still require a real 44px target. A permanently
  undersized control must fail. Record layout and rendered geometry; slow the
  native dialog animation to make this race reproducible without a fixed sleep.

Each replay writes incremental `result.json` evidence with build-independent native behavior and cleanup status. Maintained sources remain in the repository; disposable homes and owned browser processes are removed.
