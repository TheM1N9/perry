# Dashboard session and stored-file capability (issues #404, #405)

An on-demand end-to-end check against a fresh production Perry (temp
`PERRY_HOME`, spare port), real Chrome and a real runner. The HTTP-level
regressions run in CI in `artifacts/security-audit-20261028/run.mjs`; this one
covers what needs a browser: the page's CSP, cookie attributes as Chrome
stores them, and the dashboard's own unlock, sign-out and rotate flows.

```bash
pnpm build
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/dashboard-session/run.ts node_modules/.cache/dashboard-session
```

`PERRY_E2E_BROWSER` picks a Chrome binary (default: the installed Chrome
channel); `PERRY_E2E_PLAYWRIGHT` points at Playwright's `index.mjs`, as for
`artifacts/page-recovery`. The result is `result.json` in the output folder;
the exit code is 0 only when every check passed.

## What could go wrong, and the check for it

- `perry open`'s link fails to unlock in one step, or leaves the key in the
  address, `localStorage`, `sessionStorage`, `document.cookie` or the DOM.
- The session cookie is readable from script, not `SameSite=Strict`, scoped
  wider than `/api`, contains the key, or is `Secure` over plain HTTP (which
  would break LAN and phone access).
- The page has no CSP, its `script-src` allows inline script, or an injected
  inline handler runs. A positive control runs the same markup on a page
  without the policy, so a broken detector can't pass.
- The interactive-answer sandbox iframe, which inherits the page's policy,
  stops rendering. A negative control renders it the old way (`srcdoc` with its
  own nonce) and must fail, proving the policy is really in force.
- Calls, stored-file reads and byte ranges stop working through the session,
  or another port on the same host can read stored files with it.
- A stored-file id alone opens the file, an unknown id answers differently, a
  signed URL doesn't work, an expired one does, or ranges stop answering 206.
- The runner can no longer check in or fetch stored files with its token.
- A key an older dashboard left in `localStorage` isn't moved to a session and
  deleted.
- Sign-out leaves the cookie or the session usable; the unlock form accepts a
  wrong key or rejects the right one.
- Rotate key leaves the old key or old signed URLs working, signs out the
  browser that rotated, leaves other browsers signed in, or disconnects the
  runner. Rotation runs only when this checkout has no `.env.local` of its own:
  the check creates one and removes it, and never touches an owner's.
- Any uncaught page error during the run.
