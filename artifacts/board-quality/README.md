# Board quality

`run.ts` starts a throwaway Perry (temp home, loopback, fake Grok agent, no real engine or push service) and fills it
with the patterns of a Perry used for months. All the text is synthetic. It then reads the Board through `board:get`,
in Chrome, and on the phone app's web build.

```sh
pnpm build
bun artifacts/board-quality/run.ts /tmp/board-quality
```

It writes `result.json` (one entry per check, `passed`), `board.json` (the board's threads, as the owner sees them), and
screenshots: the Board at desktop and phone width in light and dark, a question's pane, Updates, and the phone's
Board in light and dark.

## The fixtures

| Pattern | Seeded |
| --- | --- |
| One chat, many turns | A chat with 22 turns |
| Finished work piling up | 55 finished chats over 12 days, 30 finished tasks, finished schedules, a chat the owner settled |
| Status reports as questions | Blocked tasks whose questions carry ids, paths, JSON and tool names, 4 days old |
| Expired approvals | Two approvals for `GOOGLESUPER_UPDATE_EXISTING_DOCUMENT` that expired in one chat, each asked again |
| Results to review | 3 blocked tasks with a saved result (`completion`) |
| Failures | A task with a stack trace, two with no reason and the same title, a failed chat turn with no reason, a failed schedule |
| Perry's upkeep | Its four built-in schedules (two failed), and one of its own ideas that failed |
| Delivery noise | 80 uncertain runs of the scheduler, 4 notifications that failed the same way |
| Goals that never move | 2 active goals, 8 milestones each, untouched for 13 days |
| Agent shorthand | A task titled `Mac: pass reference-quality steer to d5, d6, d7 builders`, started from the owner's plain request |
| Words run together | Sent through the real tool path: the fake agent calls `finish_task` and `start_task` with squeezed text |

## The checks

- `seedTheBoard`: an approval that expired twice gives one "Ask again" item, worded "Perry wanted to update a Google
  Doc, but the approval expired: ask again?".
- `gluedTextIsRefusedAtTheToolAndNeverStored`: `finish_task` and `start_task` refuse squeezed text and tell the agent to
  rewrite it. The rewritten question is saved. No stored title, prompt, question or result has words run together.
- `boardDataHasOneItemPerChat`: each chat appears once, and the settled chat not at all. The shorthand title shows the
  owner's own words.
- `theBoardOpens`: the Board loads in Chrome and finishes loading its columns, so the checks after it
  look at a working page.
- `doneIsFoldedAway`: Done holds no cards until it is opened. Once open it shows the last few days, twenty cards at a
  time, with "Show older" for the rest.
- `needsYouIsAQuestionWithButtons`: every Needs you card is one plain question with at least one button, and shows
  no ids, paths, JSON or tool names. The 4-day-old question's age is amber and says "Waiting 4 days" when
  pointed at, and the expired approval appears once.
- `resultsReadyHaveTheirOwnColumn`: saved results sit in "Ready for review", with Accept and Ask for changes.
- `everyFailureSaysWhyAndWhatNext`: every failed card has a reason line and a next step. Stack traces stay hidden.
- `perrysUpkeepIsOffTheBoard`: none of Perry's own schedules, its own failed idea, or the scheduler's noise is on the
  board. The toolbar's Upkeep counts the 4 distinct problems.
- `goalsShowProgressAndANudge`: each stuck goal's card shows "0 of 8", its next step and an Archive button; opened, it says
  "No progress in 13 days".
- `updatesBadgeCountsOnlyWhatNeedsTheOwner`: the badge is 4: the failed notifications (one line), the receipts task
  that failed twice (one line), the archive task, and the owner's failed schedule. Updates hides the scheduler noise.
- `screenshotsLightDarkDesktopPhone`: the screenshots are taken, and at phone width the page does not scroll sideways.
- `phoneBoardAsksPlainQuestions`: after pairing over the LAN proxy, the phone Board's Needs you lane shows the plain
  question and "Waiting 4 days", shows the expired approval once and no internal text; opened, the yes-or-no
  question's sheet offers Yes and the expired approval's offers Ask again.
