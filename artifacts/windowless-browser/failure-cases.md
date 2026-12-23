# Perry's windowless browser: how it can fail

Written before the replay (`run.mjs`). Each case is a check in `result.json`.

1. A window opens by default, for the agent or for the owner's **Open browser**, even on a computer with a display.
2. A request says `HeadlessChrome`: the page, a new tab, a popup, a service worker's script or its fetch.
3. Client hints are dropped or wrong: `Sec-CH-UA`, `Sec-CH-UA-Full-Version-List`, `navigator.userAgentData` and its high-entropy values, in the page and in a cross-site frame (OOPIF).
4. The screen is 800×600, smaller than the window.
5. The first start (no saved user agent) does not relaunch, hangs, leaves Chrome running or hits the profile lock. Closing does not end Chrome.
6. A user agent saved for an older version is used as it is, or relaunching never ends.
7. A corrupt `user-agent.json` breaks the launch.
8. **Open in a desktop window** no longer opens one. It is offered where there is no display.
9. After a desktop window closes, the next agent browser opens a window again.
10. read_page's renderer stops working, or loses its client hints.
11. With `--online` only: Google answers a search with its `/sorry` page.
12. Launch time regresses (p50, p99 and max over ten warm starts), or a warm start starts Chrome more than once.
