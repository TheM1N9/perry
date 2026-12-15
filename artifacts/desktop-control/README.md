# Desktop replay

The authenticated MCP replay uses a disposable home and a simulated pet. No engine, personal data, OS input or external service is involved.

Failures to catch include a missing tool, an old name bypassing approval, approval in the wrong chat or on the wrong device, silent actions in Ask or Auto, a prompt in Full, replay after claim, action after denial, stop or revocation, leaking a password or UI tree to Activity, trusting instructions on screen, a screenshot missing from the chat, capturing the wrong window, and leaving a request live after disconnect. Also check an approval revoked and re-enabled before the next poll, a Full grant downgraded during input, a runner trying to answer its own prompt, and a late result after Stop.

Run with Node 22 from the project root and a disposable output folder.

```sh
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/desktop-control/run.mjs "$OUT"
```

The separate macOS fixture excludes the posting code at compile time. The offline command below keeps the window offscreen, renders the view directly and skips desktop capture and accessibility reads. It constructs events and verifies the target and payload against its own AppKit window. Only that window can be captured. With the display asleep or without Screen Recording it uses the view's own pixels and reports the fallback. Check the JSON for ScreenCaptureKit and AX nodes before counting native capture and reading as verified.

```sh
xcrun swiftc -parse-as-library -D PERRY_FIXTURE pet/computer/Mac.swift artifacts/desktop-control/Window.swift -o "$OUT/window"
"$OUT/window" "$OUT/window.png" --offline > "$OUT/fixture.json"
```

The same replay exercises the pet's desktop session with a scripted countdown and a recording native adapter. The countdown entries in `desktop.json` give the access mode, seconds shown, decision, elapsed milliseconds and number of dispatches. No Electron window or system shortcuts are needed.

Check for a Send click missing its countdown in Full access, Cancel reaching native input or failing to inform the model, Do it now waiting or dispatching twice, early expiry, a countdown on an ordinary click or at zero seconds, an out-of-range duration, a lost model flag, a missed composer or deletion shortcut, a countdown before approval, a replayed claim, an old pet getting input, a different device releasing input, a stale reply after revocation, retained UI contents, and a session still running after cancellation.

## Speed replay failure cases

Check for missed, stale, cross-device or duplicate deliveries, reconnects without polling, leaked listeners or timers,
wrong window or region, Retina and negative-origin coordinate errors, incorrect MIME or byte counts, oversized frames,
incomplete or reordered edits, input after failure, cancellation or takeover, bypassed approval or countdown,
transient or continuously changing controls, unavailable trees, trusted screen text and typed data in traces.
Compare the same final field values and focus in both runs. Count tool calls and encoded frame bytes from the
actual responses, including verification. Keep all native input, accessibility and capture behind fixtures.

## Timing the desktop path

Run this from the project root with dependencies installed. The export uses the original
QA revision, with its own MCP server, change stream and client code. The same driver runs
against both versions. No server listens on a port. Both runs reject external fetches.
The runner writes `before.json` and `after.json` in the output directory.

```sh
export NODE_OPTIONS=--max-old-space-size=2048
OUT="$(mktemp -d)"
BASE="$OUT/base"
mkdir -p "$BASE/artifacts/desktop-control"
git archive 529befb830bf7cf40977f6ea4bc6e1b616e3e4e4 package.json app/api/backend client convex lib server runner scripts pet artifacts/secrets-at-rest/node-loader.mjs | tar -x -C "$BASE"
ln -s "$PWD/node_modules" "$BASE/node_modules"
cp artifacts/desktop-control/speed.mjs "$BASE/artifacts/desktop-control/"
(cd "$BASE" && pnpm dlx node@22 --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/desktop-control/speed.mjs "$OUT" before)
pnpm dlx node@22 --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/desktop-control/speed.mjs "$OUT" after
cat "$OUT/before.json" "$OUT/after.json"
```

The fixture clicks the first field, fills three fields using Tab, presses Enter and verifies
the result visually. It checks the final values, focus, saved state and order of all seven
actions on each run. Before, it takes a PNG before each action and one at the end.
After, it reads controls once, batches the edits, checks the returned changes and takes
one final JPEG. The 1920 × 1080 fixture has a 2× scale and negative desktop origin.

Both runs use in-memory SQLite, the authenticated MCP endpoint, the pet change stream
and a recording adapter. Simulated latencies are 100 ms per model turn (one tool call),
8 ms per tree, 12 ms per input, 20 ms per capture and 5 ms per pet call. Image encoding
and backend work run on the host. Task time includes observations and verification.
Action time is task time divided by seven. Frame size is encoded bytes before base64.
The medians cover five tasks per version. These numbers describe this fixture only.

| Median over five tasks | Before | After |
| --- | ---: | ---: |
| Time per action | 913 ms | 275 ms |
| Time per task | 6,389 ms | 1,928 ms |
| Encoded bytes per frame | 29,531 | 13,659 |
| Model turns per task | 15 | 3 |
| Frames per task | 8 | 1 |

The fixture finished 3.31× faster with all five tasks correct in each version.
