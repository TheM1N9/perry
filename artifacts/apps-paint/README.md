# Apps & skills paint at once

The Skills and Connectors pages show what this tab last read while they read it again, instead of a skeleton on every visit. Connectors also asks for the catalog alongside the accounts, not after them.

`run.ts` (removed after verification, see below) starts a production build on a throwaway Perry with five skills, opens it in headless Chrome, and moves between pages with the app's own router (`window.next.router.push`). In the page it measures how long until the content shows, and whether a skeleton showed first. It does this with no added delay and with 150 ms of network delay (DevTools network emulation).

| Visit | main, 0 ms | branch, 0 ms | main, 150 ms | branch, 150 ms |
|---|---:|---:|---:|---:|
| Skills, first | 328 ms, skeleton | 38 ms | 1,492 ms, skeleton | 333 ms |
| Skills, again | 278 ms, skeleton | 17 ms | 1,486 ms, skeleton | 323 ms |
| Connectors, first | 276 ms, skeleton | 224 ms, skeleton | 1,470 ms, skeleton | 306 ms |
| Connectors, again | 277 ms, skeleton | 16 ms | 1,492 ms, skeleton | 322 ms |

Skills is quick even on its first visit, because the chat composer's `$` menu has already read the list. What's left at 150 ms is mostly Next fetching the page itself.

Checks, all passing on the branch (`branch.json`):
- **Removed skill:** a skill removed on disk and read again with Refresh doesn't come back on the next visit.
- **Remaining skills:** the page lists the remaining ones.
- **Sign-in return:** a return from a Composio sign-in (`?connected=`) reads the accounts afresh, so a skeleton shows first.
- **Catalog requests:** one per visit (`catalogCallsFirstVisit` in each round).
- **Errors:** no uncaught page errors.

To run it again: `git show <this PR's first commit>:artifacts/apps-paint/run.ts > artifacts/apps-paint/run.ts`, then `pnpm build && bun artifacts/apps-paint/run.ts <outDir> <label>`.
