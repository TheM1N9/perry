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
