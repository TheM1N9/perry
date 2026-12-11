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

## After an action, only what changed is asked again

`client.action` re-ran **every** live query on the page after any action (the sidebar's chat list, pause, pet and update status, engines, shortcuts, the approval and question counts, projects, the keys…), four at a time. Opening Connectors made 14 such calls after its own 3, about 650 ms more at 150 ms of delay; Library did the same after `library:refresh`. Actions that only read, or whose writes the change stream announces already, now say so (`useAction(ref, { refresh: false })`): fetching Composio accounts, the catalog, token options and action searches, listing and reading skills, and the Library's catch-up. Every other action keeps the full refresh.

## Prefetch on hover

The sidebar's hover warm-up (`components/dashboard/warm.ts`) now starts all of Brain's first queries (it asked only `notes:list`, and Brain then waited on two more waves), and the keys Apps & skills reads first.

Rest 300 ms on the sidebar link, then click (`survey.ts` from this PR, `HOVER=…`; restore it with `git show <commit>:artifacts/apps-paint/survey.ts`), at 150 ms of delay:

| Page | main | branch |
|---|---:|---:|
| Apps › Connectors | 1,700 ms, skeleton | 652 ms |
| Brain | 804 ms, skeleton | 484 ms, no skeleton |
| To-dos | 661 ms, skeleton | 325 ms, no skeleton (main's was still behind the full refresh the visit before set off) |
| Library | 457 ms, skeleton | 467 ms, skeleton |
| Meetings | 489 ms, skeleton | 479 ms, skeleton |

Every page, navigated to directly, at 150 ms (`survey.ts`): on this branch a repeat visit to any page settles in 160–180 ms, about one round trip for Next to fetch the page. First visits are 300–800 ms, mostly the page's own code loading, which the sidebar's links fetch ahead of time when you hover them.
