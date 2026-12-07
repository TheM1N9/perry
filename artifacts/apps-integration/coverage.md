# What the apps plan asks for, and where it is

The apps plan (4 Dec 2026) has a v1 feature list for each app, a contract (C1–C12) and 78 edge cases (E1–E78). This
table records, for each one, where the code handling it is and whether it is done. The audit was taken on `main` at
`00eb5f9`; rows marked "fixed after the audit" were fixed by the desktop and contract follow-up. Each row says whether one of these end-to-end checks covers it:

| Check | File |
|---|---|
| **AI** | `artifacts/apps-integration/run.ts` (the phone and the desktop app against one Perry) |
| **MC** | `artifacts/mobile-chats/run.ts` (the phone's Chats tab) |
| **DA** | `artifacts/desktop-app/run.ts` (the desktop app on its own) |
| **DI** | `artifacts/desktop-installers/run.ts`, plus `pet/installer/smoke.mjs` in CI |
| **DS** | `artifacts/dashboard-session/run.ts` |
| **G** | `artifacts/apps-integration/desktop-gaps.ts` (the desktop fixes made after the audit) |
| **K** | `artifacts/apps-integration/contract-gaps.ts` (the contract checks added after the audit) |

AI and MC run the phone app's web export in headless Chrome, never a native build.

What each status means:

| Status | Meaning |
|---|---|
| done | Built, and the code does what the plan says. The check is named after ✓, or "—" when no check covers it. |
| partial | Built, but some of it is missing. The row says what. |
| missing | Not built. |
| needs real device | Only a physical phone, Apple's or Google's push service, the native camera, or a real login session can show it. The code is there. |
| blocked | It needs files another open PR owns. The row names the PR. |
| set aside | Built and kept, but not shown in the app for now. The row says why. |

Line numbers are as of `00eb5f9`. Mobile paths are under `mobile/src/` unless they start with `mobile/`. `(chats)/index.tsx` is
`mobile/src/app/(tabs)/(chats)/index.tsx`, and `[id].tsx` is `mobile/src/app/(tabs)/(chats)/chat/[id].tsx`.

## Phone app, v1 features

| id | status | where |
|---|---|---|
| P-pair | done (scanner: needs real device) | `app/pair.tsx:31-62,115-140`, `perry/provider.tsx:118-180`, `perry/server.ts:126-157`, `perry/pairing.ts:43-127` ✓ AI pairByCode, pairByQrPayload; MC pairedAsAPhoneWithItsOwnKey |
| P-chats-list | done | `app/(tabs)/(chats)/index.tsx:22-82`, `chats/pages.ts:12-68` ✓ MC listFirstPageIs30, listPagesInOnScrollWithoutGapsOrRepeats, searchFindsByTitle |
| P-chats-new | done | `(chats)/index.tsx:50`, `[id].tsx:32,43-49`, `chats/outbox.ts:158-164` ✓ AI sendAndWatchItStream |
| P-messages-paged | done | `[id].tsx:26,53,129,139` ✓ MC longChatPagesOlderMessages |
| P-streaming | done | `chats/rows.tsx:132-149`, `[id].tsx:97` ✓ MC replyStreamsLive |
| P-steps | done | `chats/rows.tsx:135-143`, `[id].tsx:79` — |
| P-queue-position | done | `chats/labels.ts:17`, `chats/rows.tsx:68` — (MC sendingWhileReplyingSteers does not check the position) |
| P-stop | done | `chats/composer.tsx:95-100`, `[id].tsx:113` ✓ MC stopEndsTheReply; AI stopTheReply |
| P-steer | done | `chats/composer.tsx:92,101-106`, `chats/outbox.ts:190` ✓ MC sendingWhileReplyingSteers; AI steerWhileReplying |
| P-photos | done | `chats/pick.ts:37-48` ✓ MC photoAndFileAttachedFromStorage; AI attachAPhoto |
| P-camera | needs real device | `chats/pick.ts:50-56`, `chats/composer.tsx:78` |
| P-files | done | `chats/pick.ts:58-62` ✓ MC photoAndFileAttachedFromStorage |
| P-copy | done | `chats/rows.tsx:22-37,73` — (on iOS, check on a device that text selection does not take the long press) |
| P-turn-error | done | `chats/rows.tsx:114-125`, `lib/turn-errors.ts` ✓ MC turnErrorShownWithCopy |
| P-voice | set aside | A chat has no mic: recording (`chats/voice.ts`, `chats/voice-note.tsx`) is kept for Riff. A voice note attached as a file is still transcribed ✓ MC noMicInAChat, voiceNoteShowsTranscribing, voiceNoteTranscribedThenTurn; AI voiceNoteTranscribed |
| P-approvals | done | `board/rows.tsx` (`ApprovalRow`: details, allow once, decline, always allow), `app/(paired)/ask/[id].tsx` (a change to Brain), `needs-you/decide.ts` ✓ AI approvalOnTheBoardAfterADroppedAnswer, approveFromTheNotification, oldNeedsYouLinkLandsOnTheBoard (Allow once on the Board) |
| P-questions | done | `chats/dock.tsx` (a chat's question docked in its chat, a task's in the Board's sheet), `needs-you/questions.tsx` ✓ AI questionDockedInItsChat, boardAnswersATaskFromItsSheet |
| P-todos | done | The To-dos tab: `app/(paired)/(tabs)/todos/index.tsx`, `todos/` (quick add, rows, swipe, Undo, the edit sheet `app/(paired)/todo/[id].tsx`) ✓ todosTabQuickAddReadsTheTime, todosTickThenUndo, todosSwipeToTomorrowThenUndo, todosEditSheetRenamesAndRepeats, todosDeleteConfirmedThenUndo, todoNotificationOpensTheTab |
| P-library | done | The Library tab: `app/(paired)/(tabs)/library/index.tsx`, `library/` (lists, rows, the kept copy, downloads, share), a file's page `app/(paired)/file/[id].tsx`, a meeting's `app/(paired)/meeting/[id]/index.tsx` and its transcript ✓ libraryFileMadeByPerry, libraryFileSharedAndOpensItsChat, libraryDeleteConfirmed, libraryMeetingNotesAndAsk, meetingNotificationOpensItsPage. On a device only: the grid's thumbnails (a browser's Image sends no key), pinch to zoom, Quick Look and the share sheet |
| P-push-kinds | done (delivery: needs real device) | `push/payload.ts:15,27-55`, `convex/notify.ts:606-683` ✓ AI approvalPushReachesExpo (an approval), libraryMeetingNotesAndAsk (Meeting notes ready); its tap: todoNotificationOpensTheTab, meetingNotificationOpensItsPage |
| P-push-tap | done | `push/push.tsx:152-161`, `push/device.ts:69-81` ✓ AI approveFromTheNotification (the web stand-in) |
| P-push-actions | done (native buttons: needs real device) | `push/device.ts:22-25`, `push/push.tsx:165-180` ✓ AI approveFromTheNotification (Approve only; Deny not checked) |
| P-dashboard | replaced | The Dashboard tab and its web view went: Settings opens from the gear on Chats (`app/(paired)/settings/`), and what needs the computer is listed on its On your computer page (`settings/computer.tsx`) ✓ AI dashboardTabGoneAndNoWebView (no `react-native-webview` in the web or iPhone bundle), settingsAndOnYourComputer_gearOpensSettings, settingsAndOnYourComputer_noPerryCommandOnAnyScreen |
| P-pause | done | `board/pause.tsx` (the Board's header and Settings' row share its sheet), `app/(paired)/settings/index.tsx` ✓ AI boardPausesAndResumes, settingsAndOnYourComputer_pauseRoundTrips |
| P-banner | done | `ui/index.tsx:61-90`, `perry/connection.ts` — |
| P-notif-settings | done | `settings/notifications.tsx` (Settings → Notifications) ✓ AI settingsAndOnYourComputer_pagesSave |
| P-unpair | done | `app/(paired)/settings/index.tsx` (asked first in an action sheet), `perry/provider.tsx`, `push/push.tsx` (`forgetToken`) ✓ AI pairByQrPayload, settingsAndOnYourComputer_unpairForgetsTheKey (the push token goes, a reload stays on Pair). The key stays valid on the server until the phone is removed in Settings → Devices. A pairing link opened while paired asks first (`perry/pair-link-sheet.tsx`) ✓ AI settingsAndOnYourComputer_pairLinkToTheSamePerry |
| P-dark | done | `theme.ts:28-30`, `app/_layout.tsx:16-21`, `mobile/app.json` (`userInterfaceStyle: automatic`) — |
| P-dynamic-type | partial | Text scales: nothing sets `allowFontScaling`. These boxes keep a fixed size: the 44×44 composer buttons (`chats/composer.tsx:153`), the 22×22 to-do check (`todos/rows.tsx`, in a 56×56 target) and the jump pill, fixed at `bottom:110` (`[id].tsx:177`) |
| P-voiceover | partial | Labelled in `(chats)/index.tsx`, `chats/composer.tsx`, `chats/rows.tsx` and `todos/rows.tsx` (a to-do's row has Done, Tomorrow and Delete as actions). "Jump to latest" is about 34 pt tall (`[id].tsx:151-156`). `accessibilityLiveRegion` (`chats/rows.tsx:34,140`) works on Android only, so on iOS streaming text and "Copied" are not announced |

## Desktop app, v1 features

| id | status | where |
|---|---|---|
| D-window-local | done | `pet/desktop/server.js:60-99`, `pet/desktop/index.js:105-134` ✓ DA opensSignedIn, anInstalledAppFindsTheKeyThroughThePerryCommand; AI desktopLocalOwnerMode |
| D-window-paired | done | `pet/desktop/server.js:171-200`, `pet/desktop/index.js:413-428`, `pet/desktop/screen.html` ✓ DA anotherComputerPairsByCode; AI desktopPairedAsADesktopDevice |
| D-tray-open | done | `pet/desktop/index.js:144-157,346,492-494` ✓ DA trayHasItsItemsAndTheCount (Xvfb has no tray to draw: a real tray needs a real device) |
| D-tray-needs-you | done | `pet/desktop/index.js:347,382-394`, `pet/desktop/alerts.js:23-24` ✓ DA trayHasItsItemsAndTheCount, needsYouOpensTheBoard |
| D-tray-pause | done | `pet/desktop/index.js:326-328,350` ✓ DA pauseAndResumeReachPerry |
| D-tray-talk | blocked on #435 | The item is at `pet/desktop/index.js:352` but stays greyed out: `pet/main.js:643-656` passes no `talk` until #435 lands |
| D-tray-pet | done | `pet/desktop/index.js:353-354`, `pet/main.js:548-558,647-655` ✓ DA thePetIsAModeOfIt |
| D-tray-quit | done | `pet/desktop/index.js:357`, `pet/main.js:907-927` ✓ DA aRestartRestoresTheWindow, noAppProcessLeft |
| D-notify-approval | done | `pet/desktop/alerts.js:58-64` (never a command's text), `pet/desktop/index.js:174-218` ✓ DA newApprovalNotifiesAndTheClickOpensIt, answeredElsewhereTakesItsNotificationDown, quietWhileTheOwnerLooks |
| D-notify-question | done (fixed after the audit) | `pet/desktop/alerts.js:65-70`, `pet/desktop/live.js:100-110` (busy chats searched until every waiting question is found) ✓ DA aQuestionNotifiesAndTheClickOpensItsChat; G aQuestionInAnyRunningChatIsNotified |
| D-notify-reply | done | `pet/desktop/alerts.js:31-38,71-84` ✓ DA answeredElsewhereTakesItsNotificationDown, aDeletedChatsReplyNotificationComesDown |
| D-notify-click | done | `pet/desktop/index.js:178`, `pet/desktop/alerts.js:15-20` ✓ DA, AI (Windows toasts: needs real device) |
| D-talk | blocked on #435 | Not on main. PR #435 adds `pet/desktop/talk*` |
| D-single-instance | done | `pet/main.js:225-229,660-678` ✓ DA aSecondLaunchFocusesTheFirst |
| D-login | done (macOS and Windows: needs real device) | `pet/desktop/login.js`, `pet/desktop/index.js:330-369` ✓ DA openAtLoginIsWrittenAndRemoved (Linux) |
| D-window-pos | done | `pet/desktop/window.js:31-43,68-114` ✓ DA aRestartRestoresTheWindow |
| D-not-running | done | `pet/desktop/index.js:300-322`, `pet/desktop/server.js:203-250`, `pet/desktop/screen.html` ✓ DA startButtonStartsPerry, aStoppedPerryIsSaidAndFoundAgain |
| D-installers-mac | done (installing: needs real device) | `pet/installer/build.mjs:33,137-149`, `.github/workflows/desktop.yml` ✓ smoke in CI |
| D-installers-win | done (installing: needs real device) | `pet/installer/build.mjs:150-152`, `.github/workflows/desktop.yml` ✓ smoke in CI |
| D-installers-linux | done | `pet/installer/build.mjs:153-169` ✓ DI (all checks) |
| D-signing-notes | done (fixed after the audit) | `docs/desktop-install.md:119-201`, linked from `README.md` (Phone and desktop apps, and `perry desktop` in the commands) and `INSTALL.md` (The desktop app) — |
| D-pet-mode | done | `pet/main.js:643-656,696-703,898-903` ✓ DA thePetIsAModeOfIt |

## Contract

| id | status | where |
|---|---|---|
| C1 | done | `convex/schema.ts:557-585` ✓ AI pairByCode; DA anotherComputerPairsByCode |
| C2 | done (fixed after the audit) | `convex/devices.ts:140-225`, `convex/lib/devices.ts:23-30,150-165`, `convex/schema.ts` (`petPairing.kind`). A code made for one kind pairs only that kind and stays usable for it; Settings makes one for either ✓ AI pairByQrPayload; K pairingCodeIsForTheKindItWasMadeFor |
| C3 | done | `server/devices.ts:24-81,125-168` ✓ apps-dashboard-security deviceNeverReachesOwnerOnlyPlaces |
| C4 | done | `app/api/session/route.ts:31-53`, `server/session.ts:59-171` ✓ apps-dashboard-security signedInByTheFragmentAsThePhone; DA anotherComputerPairsByCode |
| C5 | done | `app/api/version/route.ts` ✓ AI, DA |
| C6 | done | `app/api/backend/events/route.ts:13-64` ✓ AI revokeThePhone; K eventsNeedAKey (none, wrong, owner, device) |
| C7 | done | `convex/dashboard.ts:281-302` ✓ MC listFirstPageIs30, listPagesInOnScrollWithoutGapsOrRepeats |
| C8 | done | `convex/dashboard.ts:1109-1128` ✓ AI attachAPhoto; MC photoAndFileAttachedFromStorage |
| C9 | done | `lib/voice-note.ts`, `convex/brain.ts:660-673`, `convex/speech.ts`, `server/whatsapp-voice.ts` ✓ AI voiceNoteTranscribed; MC voiceNoteTranscribedThenTurn |
| C10 | done | `convex/schema.ts:594-605`, `convex/push.ts`, `server/push.ts` ✓ AI pairByCode, approvalPushReachesExpo; K goneTokenDeletedFromReceipts. Not checked: batches of more than 100 |
| C11 | done | `convex/approvals.ts:547`, `convex/questions.ts:87`, `convex/codex.ts:1508-1513`, `convex/notify.ts:80-83,606-735`, `convex/meetings.ts:570` ✓ AI approvalPushReachesExpo, libraryMeetingNotesAndAsk (Meeting notes ready); K replyAndTodoPushed (with previews off). Not checked: push standing in for Telegram and WhatsApp |
| C12 | done | `scripts/remote.ts`, `scripts/perry.ts:856-857`, `convex/lib/devices.ts:128-157` ✓ K perryRemoteOnAndOff (a stand-in `tailscale`) |
| F-devices-ui | done | `components/dashboard/devices.tsx`, mounted at `components/dashboard/screens/settings.tsx:63` — no check of the page itself |

## Edge cases

### Pairing and auth

| id | status | where |
|---|---|---|
| E1 | done | `convex/devices.ts:60-62,170-174`, `perry/pairing.ts:94-96,115` — |
| E2 | partial | `convex/devices.ts:63-65,173`, `perry/pairing.ts:121`. A code closed after 10 wrong tries vanishes from Settings → Devices without a word (`components/dashboard/devices.tsx:38-42`). The Pair button makes a new one |
| E3 | partial | `convex/lib/devices.ts:150-157`, `components/dashboard/devices.tsx:85-98`, `perry/pairing.ts:60-61`. The QR shows whenever the settings say an address exists (serve status, `PERRY_HOST`), never after one has answered |
| E4 | done | `perry/server.ts:10,126-157`, `perry/provider.tsx:118-177` ✓ AI pairByQrPayload |
| E5 | partial | `perry/server.ts:146,153`, `perry/connection.ts:135`. With Tailscale off, a ts.net name fails DNS, so "blocked" wins over "Turn on Tailscale on this phone". A QR that also lists a LAN address never shows the Tailscale line |
| E6 | done | `perry/server.ts:213-217`, `perry/connection.ts:162`, `pet/desktop/index.js:280-286`, `server/devices.ts:139-143` ✓ AI revokeThePhone, revokeTheDesktop |
| E7 | done | `server/session.ts:59-63`, `pet/desktop/index.js:264-297` ✓ DA aRotatedKeySignsInAgain, rotatingFromSettingsKeepsThisWindowSignedIn. Not checked: a device key still working after the rotation |
| E8 | done | `convex/devices.ts:199-203`, `perry/pairing.ts:78-87` ✓ AI pairByQrPayload; DA anotherComputerPairsByCode |
| E9 | done (Keychain over a reinstall: needs real device) | `perry/provider.tsx:93-106`, `perry/connection.ts:137-139,162` — |
| E10 | done | `perry/server.ts:134,143,202`, `perry/connection.ts:124-126`, `pet/desktop/server.js:143-149` ✓ DA anotherComputerPairsByCode |
| E11 | done | No `console.*` in `mobile/src`; `server/devices.ts:149,156`, `pet/main.js:48-58` ✓ AI noKeyInLogs; DA theKeyIsInNoOutputOrLog |
| E12 | done | `server/devices.ts:155-158`, `components/dashboard/page-error.tsx:21-29` ✓ apps-dashboard-security deviceNeverReachesOwnerOnlyPlaces |
| E13 | done | `server/sync/core.ts:17-21`, `convex/lib/devices.ts:54`, one server in `perry/store.ts` — |

### Network

| id | status | where |
|---|---|---|
| E14 | done | `perry/connection.ts:33,111,153` (1, 2, 5, 10 and 30 s, ±20% jitter), `pet/desktop/live.js:19,206-207` — |
| E15 | done | `ui/index.tsx` (the banner), `chats/outbox.ts`: a message written while Perry is away waits and goes once it is back, in order ✓ `offlineMessagesWaitAndGoInOrder` |
| E16 | done | `client/backend.ts:205-250,464-475`, `chats/outbox.ts:192-210`, `convex/dashboard.ts:1148-1157,1217-1224` ✓ MC lostAnswerSendsOnceByRequestId |
| E17 | done | `server/request-limits.ts:25-34`, `perry/connection.ts:129,155-165`, `client/backend.ts:189-213`, `pet/desktop/live.js:125` — |
| E18 | done | `app/api/backend/events/route.ts:40-44`, `perry/provider.tsx:112-151`. One stream per app since the Dashboard tab's web view, which kept a second, went |
| E19 | done | `perry/server.ts:81-102`, `perry/connection.ts:130-131` — |
| E20 | done | `perry/server.ts:12,132` — |
| E21 | done (iOS's local network prompt: needs real device) | `mobile/app.json`, `perry/server.ts:41-45,148-149`, `app/pair.tsx:99` — |
| E22 | done | `board/rows.tsx` (`ApprovalRow` details), `perry/pairing.ts:94` (times from the server) — |

### Live replies

| id | status | where |
|---|---|---|
| E23 | done | `[id].tsx:63-65`, `perry/provider.tsx:112-115` ✓ MC backgroundRecoveryNoDuplicates |
| E24 | done | `chats/labels.ts:64-74`, `chats/rows.tsx:16,136-146` — |
| E25 | done | Push by `convex/codex.ts:1508-1513`; unread dot at `(chats)/index.tsx:38,92-99`. The app icon gets no badge (`push/device.ts:18`) — |
| E26 | done | `lib/turn-errors.ts:48` (`unreachable`), `chats/rows.tsx:114-125` ✓ MC turnErrorShownWithCopy (a general error, not `unreachable`) |
| E27 | done | `chats/labels.ts:17,20`, `[id].tsx:89-96` ✓ MC sendingWhileReplyingSteers |
| E28 | done | `[id].tsx:137-156` ✓ MC longChatPagesOlderMessages, jumpToLatestShownWhenScrolledUp (whether the scroll position is kept is not checked) |

### Sending

| id | status | where |
|---|---|---|
| E29 | done | `chats/outbox.ts:111-124`, `chats/composer.tsx:46` ✓ MC noDuplicateOnScreen |
| E30 | done | `chats/outbox.ts:194-210`, `chats/labels.ts:33` ✓ MC lostAnswerSendsOnceByRequestId |
| E31 | done | `[id].tsx:105,158-162`, `convex/dashboard.ts:1114,1166` — |
| E32 | partial | Read-only and labelled inside the thread (`[id].tsx:105,160`). The list (`ChatSummary`, `convex/dashboard.ts:174-198`) has no contact or guest flag, so it labels them only "Telegram" or "WhatsApp" |
| E33 | done | `chats/labels.ts:46-53`, `convex/dashboard.ts:213-256` — |
| E34 | done | `chats/pick.ts:7-27`, `chats/composer.tsx:46`, `convex/dashboard.ts:1082,1172` — (the server ignores empty text without naming a limit; the app never sends it) |

### Attachments and voice

| id | status | where |
|---|---|---|
| E35 | done | `chats/outbox.ts:166-217`, `chats/rows.tsx:100-108` — |
| E36 | done | `server/devices.ts:159-163`, `chats/outbox.ts:172-184` ✓ MC photoAndFileAttachedFromStorage; AI attachAPhoto |
| E37 | done | `chats/files.ts:13-21`, `chats/pick.ts:43` — |
| E38 | set aside | With the mic (P-voice): `chats/voice.ts` |
| E39 | done | `lib/voice-note.ts:14-17`, `convex/speech.ts:44-46`, `convex/brain.ts:665-673`, `chats/labels.ts:16,34` ✓ MC voiceNoteShowsTranscribing (the failure path is not checked) |

### Push

| id | status | where |
|---|---|---|
| E40 | done | `push/cards.tsx:12-17`, `app/(paired)/(tabs)/board/index.tsx` (the Board's outcome notice) — |
| E41 | done | `push/push.tsx:98-128`, `convex/push.ts:95-111` ✓ AI pairByCode, pairByQrPayload |
| E42 | done | `convex/push.ts:189-204,246-255` — |
| E43 | needs real device | `push/device.ts:38-58`, `push/cards.tsx:35`, `mobile/README.md` |
| E44 | done | `convex/notify.ts:703-735` (one per item, replies collapsed per chat, quiet hours and the day's limit) — |
| E45 | partial | `convex/approvals.ts:632-641,950-955`, `needs-you/decide.ts:24-69` ✓ AI approveFromTheNotification, desktopPairedAsADesktopDevice. Only the kind of device that answered is recorded ("phone", "desktop"), not which one |
| E46 | done | `convex/notify.ts:737-758`, `convex/approvals.ts:325`, `push/push.tsx:183-197` ✓ AI approveFromTheNotification (after an answer; the push for an approval that ran out is not checked) |
| E47 | done | `convex/notify.ts:595-626,685-693`, `push/cards.tsx:39-44` ✓ AI approvalPushReachesExpo (no command; turning previews off is not checked) |
| E48 | partial | `convex/push.ts:138-153`, `convex/notify.ts:720-726`, `components/dashboard/shell.tsx:110-123` ✓ apps-push E48_quietWhileAtTheDesk. A focused but idle desktop window does not count as being at the desk: only keys and the mouse in its page do. The desk time is kept in memory |

### Phone lifecycle and UI

| id | status | where |
|---|---|---|
| E49 | done | `(chats)/index.tsx:30-81`, `chats/cache.ts:13-30` ✓ MC offlineColdStartShowsLastList |
| E50 | done | `chats/outbox.ts` (`changed`, `restore`): what isn't sent is kept on the phone. Killed during an upload, the message shows as not sent with Retry at the next launch, and one that did reach Perry isn't offered again ✓ apps-chats killedUploadFailedWithRetry, closedBeforeAnswerShownOnceNotUnsent |
| E51 | partial | `theme.ts:39` (44 pt), `ui/index.tsx:138`. See P-dynamic-type and P-voiceover |
| E52 | done | `app/(paired)/approval/[id].tsx`, the `/chat/[id]` route, `scheme: perry` in `mobile/app.json` — |
| E53 | partial | `[id].tsx:124,157`, `ui/index.tsx:81-90`, `supportsTablet: false`. The iOS keyboard offset is fixed at 90 (`[id].tsx:124`) whatever the header's height, Android sets no `behavior`, and the jump pill is fixed at `bottom:110` |
| E54 | done | `perry/server.ts:7-8,84,93-94`, `perry/connection.ts:121-123`, `app/pair.tsx:69-81`, `ui/index.tsx:73-74` — |

### Dashboard view

| id | status | where |
|---|---|---|
| E55 | done | `pet/desktop/index.js:116-129` (the phone's Dashboard tab, which also signed in this way, went) ✓ apps-dashboard-security signedInByTheFragmentAsThePhone; DA opensSignedIn |
| E56 | done (desktop fixed after the audit) | Phone: no web view since the Dashboard tab went. Desktop: the main window in `pet/desktop/window.js:62-64,122-132`; every window it opens in `pet/desktop/pages.js` (`adopt`), with the same rules ✓ G childWindowLinksOpenInTheBrowser |
| E57 | done (desktop fixed after the audit) | Phone: no web view since the Dashboard tab went. Desktop: `pet/desktop/pages.js` (`onDownload`): to Downloads, numbered beside one of the same name, a notification that opens it, a window opened only for the file closed ✓ G downloadGoesToDownloadsAndSaysSo, aWindowOpenedForAFileClosesAfterIt |
| E58 | done | `server/devices.ts:155-158`, `components/dashboard/page-error.tsx:21-29` ✓ apps-dashboard-security deviceNeverReachesOwnerOnlyPlaces |

### Desktop

| id | status | where |
|---|---|---|
| E59 | done | `pet/main.js:225-229,660-678` ✓ DA aSecondLaunchFocusesTheFirst |
| E60 | done | `pet/desktop/index.js:300-322`, `pet/desktop/screen.html` ✓ DA startButtonStartsPerry |
| E61 | done | `pet/desktop/server.js:171-200` ✓ DA anotherComputerPairsByCode; AI desktopPairedAsADesktopDevice |
| E62 | blocked on #435 | The pet's hotkey falls back already (`pet/main.js:829`, `pet/voice.js:214-230`). The desktop talk hotkey is in #435 |
| E63 | blocked on #435 | Not on main: the macOS microphone explanation, and the tray item standing in for a hotkey on Wayland, are in #435 |
| E64 | done (macOS prompt, Windows toasts: needs real device) | `pet/desktop/index.js:433-443,482-486`, `pet/main.js:682`, `pet/installer/entry.js:13-17` — |
| E65 | done | `pet/desktop/index.js:31-38,159-164,371-377,497` ✓ DA withNoTrayTheWindowCarriesTheMenu |
| E66 | done | `pet/desktop/window.js:31-43,86-95` ✓ DA aWindowSavedOffScreenComesBackOnScreen |
| E67 | done (fixed after the audit) | `docs/desktop-install.md:9-59`, now linked from `README.md` and `INSTALL.md` — |
| E68 | done | `pet/main.js:643-656,696-703` ✓ DA thePetIsAModeOfIt |
| E69 | done (fixed after the audit) | Teardown: `pet/desktop/index.js` (`dispose`), `window.js:154-164`, `live.js:212-222`, `pages.js` (`dispose`, `closeAll`), `pet/main.js:907-927`. Bounded maps and sets: `index.js` notifications (20), `pages.js` download notes (5) and open windows (removed as they close), `live.js` cleared on close, `alerts.js` replaced each time ✓ DA openingAndClosingPilesNothingUp; G childWindowsCloseWithTheMain |

### Security and upgrades

| id | status | where |
|---|---|---|
| E70 | done | `server/api.ts:63-70`, `app/api/session/rotate/route.ts:21`, `server/session.ts:112-130`, `server/devices.ts:63-64` ✓ apps-dashboard-security deviceNeverReachesOwnerOnlyPlaces; DS. Not checked: a device session refused at `/api/backend/admin` and at rotation |
| E71 | done | Same code as C6 ✓ AI revokeThePhone |
| E72 | done | `convex/devices.ts:75-82` ✓ AI revokeThePhone |
| E73 | done | `convex/devices.ts:60-69`, `server/request-limits.ts:8` — |
| E74 | done | `convex/lib/devices.ts:159-165` ✓ AI pairByQrPayload |
| E75 | done | `README.md:111` — |
| E76 | done | `perry/server.ts:84,93`, `pet/desktop/server.js:178-182` — |
| E77 | done | `convex/devices.ts:241-252` ✓ AI revokeThePhone, revokeTheDesktop |
| E78 | done | `convex/devices.ts:204` (only `dev_` keys) ✓ AI pairByCode; DA anotherComputerPairsByCode |

### Reply speed

S1–S5 are the plan's latency streams, not the apps. They are listed so the table is complete, and were not audited here.

| id | status | where |
|---|---|---|
| S-a … S-e | not audited | reply-speed streams S1–S5 (`convex/memories.ts`, `convex/brain.ts`, `runner/engines/*`) |

## Counts

| | done | partial | missing | needs real device | blocked | set aside |
|---|---|---|---|---|---|---|
| Phone features (29) | 25 | 2 | 0 | 1 | 0 | 1 |
| Desktop features (22) | 20 | 0 | 0 | 0 | 2 | 0 |
| Contract (13) | 13 | 0 | 0 | 0 | 0 | 0 |
| Edge cases (78) | 66 | 8 | 0 | 1 | 2 | 1 |

Rows marked "done (… needs real device)" are counted as done; only the part named in brackets waits for a device. The
partial or missing items, grouped by the agent that owns each area in the current split of the work:

- **Pairing and network (E1–E22):** E2, E3, E5.
- **Replies, sending and voice (E23–E39, E49–E54):** E32, E51, E53, P-dynamic-type, P-voiceover.
- **Push and Needs you (E40–E48):** E45, E48.
- **Dashboard view and security (E55–E58, E70–E78):** none left. E56 and E57 (desktop side) were fixed after the audit.
- **Desktop and contract (E59–E69, C1–C12):** none left. E67, E69, D-notify-question, D-signing-notes and C2 were fixed
  after the audit, and C6, C10, C11 and C12 got checks.
- **Hold-to-talk (#435):** D-talk, D-tray-talk, E62, E63.
