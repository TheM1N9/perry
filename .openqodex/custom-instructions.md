# Instructions for the OpenQodex reviewer

## What this repo is

Perry: a Next.js 16 dashboard (`app/`, `components/`), convex-style functions in `convex/` served by `server/` over SQLite, a supervisor in `scripts/perry.ts`, agent engines in `runner/engines/`, an Electron desktop app and pet in `pet/`, and an Expo phone app in `mobile/`.

## Conventions the code follows

- pnpm only; never npm or npx.
- Next.js 16 has breaking changes from older versions. Judge Next.js code against `node_modules/next/dist/docs/`, not older APIs.
- Users never run a CLI. Every flow must work in the apps' UI; user-facing text must not tell anyone to run `perry …`.
- Settings and UI copy are terse: a label and a control, no helper paragraphs.
- Testing is end-to-end; the repo does not add unit tests for new code.

## Never flag

- Missing unit tests.
- Generated Next.js agent-rules blocks in AGENTS.md.

## Always check

- The dashboard and the pet stay open for days. Every listener, observer, timer and `requestAnimationFrame` needs a teardown that runs, including on unmount mid-flight. Every module-level Map or Set needs eviction (keyed on id, never id plus revision). Flag any leak that would only show after hours.
- Secrets (the dashboard key, tokens) must never be logged, sent to the client, or committed.
- Phone code (`mobile/`) runs on Hermes: no browser-only APIs, and it must not embed the desktop dashboard in a WebView.
- Never build code from values: a script string passed to `page.evaluate`, `executeJavaScript`, `Runtime.evaluate`, `new Function` or `eval` must be constant text. Values go in as arguments (`page.evaluate(fn, arg)`, CDP `Runtime.callFunctionOn` with arguments, or a preload bridge). CodeQL fails PRs on this ("Improper code sanitization"), including in `artifacts/` test scripts.
