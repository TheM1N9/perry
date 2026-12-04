# Settling chats, end to end

An on-demand check of settled chats (`convex/settle.ts`). It drives the owner's
settle and Undo, settle and advance, agents settling through Perry's MCP tools,
the refusals, settling by itself after idle days, and deleting settled chats for
good on a clock weeks ahead. It runs a fresh production Perry (temporary
`PERRY_HOME`, a spare port) with Perry's real runner driving the fake Grok agent
(`../engine-acp`). The dashboard runs in headless Chrome, and so does the
phone's Expo web export (`../mobile-chats/phone.ts`). No model is called.

```bash
pnpm build
pnpm --dir mobile install
bun artifacts/settle-chats/run.ts node_modules/.cache/settle-chats
```

`PERRY_E2E_WEB` reuses a web export, and `PERRY_E2E_BROWSER` picks the Chrome
binary. The output folder gets `result.json` and the screenshots:

- the dashboard's Settled section in light and in dark;
- the phone's Settled screen in light and in dark;
- Settings → Chats on both;
- the phone's Undo bar;
- the clean-up notice.

The exit code is 0 only when every check passed.

The clock is faked through the admin endpoint: `settle:sweep { now }` is the
hourly job run as if it were 8 days and then 20 days later, with settled chats deleted after 9 days.

## What could go wrong, and the check for it

- Settling twice, or Undo twice, changes something, or a settled chat still
  shows in the open list → `settleIsIdempotentAndListsSplit`,
  `undoBringsItBackLeavingNoTrace`.
- Settle and advance opens a chat from another project, or none →
  `settleAndAdvanceGoesToTheNextOpenChat`,
  `dashboardSettleAdvancesAndUndoReturns`.
- A new message leaves the chat settled → `newMessageUnsettles`.
- A chat is settled while Perry replies or while an approval waits →
  `refusedWhileReplying`, `refusedWhileApprovalWaits`,
  `dashboardSettleDisabledWhileApprovalWaits`.
- An agent cannot settle its own chat, settles it mid-reply, or reaches a chat
  outside its project → `agentSettlesItsOwnChatWhenReplyEnds`,
  `agentRefusedForAChatOutOfReach`, `agentSettlesAnotherChatInReach`,
  `agentUnsettles`.
- The keyboard shortcut does nothing → `keyboardShortcutSettles`.
- The Settled section or a settled chat doesn't say when it goes →
  `dashboardSettledSectionListsWithDeletesIn`, `dashboardNoticeSaysDeletesIn`,
  `phoneSettledScreenSaysDeletesIn`.
- The phone's list shows settled chats, a swipe doesn't settle, or Undo doesn't
  bring the chat back → `phoneListLeavesSettledOut`,
  `phoneSwipeSettlesAndUndoReturns`.
- The days don't save, or one app doesn't show what the other set →
  `retentionSavedFromDashboard`, `retentionRoundTripsDashboardAndPhone`.
- Idle chats never settle by themselves, or ones kept open or still asking do →
  `autoSettleAfterIdleDays`.
- Deleting leaves rows, messages or the uploaded file behind →
  `autoDeleteRemovesEverythingTheChatOwned` (every table is searched for the
  chat's id; only approvals, memories and notes may still name it, plus
  `workerEvents` and `screenLooks`, which have no index by chat yet),
  `autoDeleteRemovesItsFile`.
- Deleting takes a pinned, open or unsettled chat →
  `autoDeleteKeepsPinnedOpenAndUnsettled`.
- A clean-up goes unrecorded → `cleanupLoggedAndNoted` (the server log's
  "deleted N settled chats, freed X MB" and `lastCleanup`),
  `cleanupNoticeInSettings`.
- A page throws → `noUncaughtPageErrors`.
