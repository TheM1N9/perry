# Desktop replay

The authenticated MCP replay uses a disposable home and a simulated pet. No engine, personal data, OS input or external service is involved.

Failures to catch include a missing tool, an old name bypassing approval, approval in the wrong chat or on the wrong device, silent actions in Ask or Auto, a prompt in Full, replay after claim, action after denial, stop or revocation, leaking a password or UI tree to Activity, trusting instructions on screen, a screenshot missing from the chat, capturing the wrong window, and leaving a request live after disconnect. Also check an approval revoked and re-enabled before the next poll, a Full grant downgraded during input, a runner trying to answer its own prompt, and a late result after Stop.

Run with Node 22 from the project root and a disposable output folder.

```sh
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/desktop-control/run.mjs "$OUT"
```

The separate macOS fixture excludes the posting code at compile time. It constructs events and verifies the target and payload against its own AppKit window. Only that window can be captured. With the display asleep or without Screen Recording it uses the view's own pixels and reports the fallback. Check the JSON for ScreenCaptureKit and AX nodes before counting native capture and reading as verified.

```sh
xcrun swiftc -parse-as-library -D PERRY_FIXTURE pet/computer/Mac.swift artifacts/desktop-control/Window.swift -o "$OUT/window"
"$OUT/window" "$OUT/window.png" > "$OUT/fixture.json"
```

The same replay drives the production desktop runner with a fake input source,
fake panel and a recording dispatcher. It never imports Electron or invokes
any native helper. Check `desktop.json` for the elapsed time to pause and the
dispatch order. Failures include an extra action while paused, replaying an old
approval, accepting a failed read as fresh, losing the second Escape between
steps, stopping a different turn, or leaving a watcher or window after exit.

The MCP replay also checks pointing on old and current pets, target validation,
owner preferences, wrong and correct clicks, cancellation, cleanup, and that
teaching cannot dispatch input. The Electron replay below uses two virtual
display frames and hidden fixture windows. It fails on incorrect scale or
origin, missing click-through configuration, a label interpreted as HTML,
a stale target, input reaching the control dispatcher, a hint present at
capture time, or a window or listener surviving teardown. Only the fixture's
own renderer pixels are saved. The fake input source uses the same local
hit/miss protocol as the native watcher. No OS input, Screen Recording or
Accessibility access is needed. This exercises Electron's configuration and
synthetic event routing, not the OS compositor or real input hooks.

With the pet dependencies installed, from the repository root on macOS:

```sh
home="$(mktemp -d)"
env -u ELECTRON_RUN_AS_NODE PERRY_HOME="$home" pnpm --dir pet exec electron ../artifacts/desktop-control/overlay.mjs "$OUT" --user-data-dir="$home"
```

Use an absolute disposable output directory. Inspect `overlay.json`, the
annotation PNGs and the clean fixture capture, then remove the temporary
directories.

## Screenshot retention

The Node replay also writes `retention.json`. It injects a one-pixel PNG at the pet boundary, advances the fixture clock and reopens a private SQLite database. Run the Node command above without the native fixture.

Check for a missing live image or MCP image, an older frame shown as latest, missing action details, leaked UI values, accidental runner uploads, resumed image context, premature deletion during a task or pin window, pins lost before or after completion, Keep or 24-hour expiry ignored, and Look attachments removed. Exercise a crash before fulfil, a lost running turn, a restart with finished frames, failed unlink retries, an invalid upload path, stale media URLs, a copied chat retaining files, and removed images in exports or memory.

## Desktop countdown

The same replay exercises the pet's desktop session with a scripted countdown and a recording native adapter. The countdown entries in `desktop.json` give the access mode, seconds shown, decision, elapsed milliseconds and number of dispatches. No Electron window or system shortcuts are needed.

Check for a Send click missing its countdown in Full access, Cancel reaching native input or failing to inform the model, Do it now waiting or dispatching twice, early expiry, a countdown on an ordinary click or at zero seconds, an out-of-range duration, a lost model flag, a missed composer or deletion shortcut, a countdown before approval, a replayed claim, an old pet getting input, a different device releasing input, a stale reply after revocation, retained UI contents, and a session still running after cancellation.

Also check that cancelling a sensitive screenshot cannot reserve an upload or dispatch a capture, and that stopping the turn still expires earlier unpinned frames.
