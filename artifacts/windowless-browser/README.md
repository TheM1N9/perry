# Perry's windowless browser

Perry's browser runs without a window by default and shows in the chat's browser panel. Windowless Chrome calls itself `HeadlessChrome` and reports an 800×600 screen, which Google answers with its "unusual traffic" page. So Perry starts it with the user agent the same Chrome has with a window, restores the client hints over CDP, and gives it a 1920×1080 screen (`convex/lib/browser-launch.ts`; `docs/browser-architecture.md`).

This replay drives the real launch code with an installed Chrome, Edge or Chromium (`findBrowser`, or `PERRY_BROWSER_PATH`). It uses a loopback site that records what every request says, and the owner's dashboard actions (`server/browser-host.ts`). It does not start the server, an engine or a model turn. Every failure case in `failure-cases.md` is a check.

```sh
node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/windowless-browser/run.mjs <outDir>
# with a display, to check "Open in a desktop window" too (Linux):
xvfb-run -a node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/windowless-browser/run.mjs <outDir>
# and live Google searches:
… run.mjs <outDir> --online
```

It writes `result.json`: the checks, the fingerprint the page saw, launch times (p50, p99 and max over ten warm starts), and Chrome's memory. With `--online` it also writes `google.png`. It uses a new `PERRY_HOME` for each run and removes it afterwards. On GitHub's Linux runners, where user namespaces block Chrome's sandbox, it starts Chrome through a wrapper that turns the sandbox off.

Measured on Linux with Chrome 159 (#769):
- **Before:** every Google search was blocked, and requests said `HeadlessChrome`.
- **After:** results for all three searches.
- **Warm start** p50 / p99 / max: about 720 / 740 / 750 ms.
