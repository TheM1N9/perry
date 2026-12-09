# The phone app and the desktop app together

An on-demand check of the apps plan's "hour 7.5" flow, minus the physical
devices. One fresh production Perry (temporary `PERRY_HOME`, a spare port, the
real runner driving the fake Grok agent from `../engine-acp/fake-agent.ts`), the
phone app's Expo web export in headless Chrome (a fake microphone), and the
desktop app (`pet/ --desktop`) on a display, session bus and notification
daemon of its own, all against that one Perry. No model is called.

```bash
pnpm build
pnpm --dir mobile install && pnpm --dir pet install
bun artifacts/apps-integration/run.ts /tmp/perry-apps-e2e     # PERRY_E2E_XVFB=/path/to/Xvfb if it is not on PATH
```

The output folder gets `result.json` (each check, what it saw, and the pushes
and notifications that went out) and screenshots. The exit code is 0 only when
every check passed.

It reuses the other harnesses: Perry from `../engine-acp/harness.ts`, the
phone's Chrome from `../mobile-chats/phone.ts`, the voice worker stand-in from
`../mobile-chats/fake-voice-worker.mjs`, and the desktop room and launcher from
`../desktop-app/room.ts` (so it needs what that README lists: Linux, `Xvfb`,
`dbus-daemon`, Python's `gi`). Elsewhere, or with `PERRY_E2E_NO_DESKTOP=1`,
the desktop half is skipped. Like the desktop check, it refuses a checkout with
a `.env.local`, and writes a throwaway one while the desktop app runs as the
owner.

## What stands in for what

- **The phone's network.** Perry listens on loopback. The pairing QR names this
  computer's own addresses (Tailscale, LAN) at Perry's port, as it would for a
  phone, and a proxy takes that port on each of them. It serves the app's web
  export and passes `/api/*` on to Perry, so the address in the QR code is the
  app's own origin, as a browser needs. It answers only this computer. Chrome is
  told to treat that http address as secure, for the microphone.
- **The dashboard as a device.** The paired desktop app loads the dashboard
  from a second, pass-through address of the same proxy. The phone app has no
  web view: the dashboard stays on the computer.
- **Push.** `PERRY_EXPO_PUSH_URL` points Perry at a stand-in for Expo's push
  service, which records each message. The app's web stand-in for the phone's
  notifications (`mobile/src/push/device.web.ts`, `window.__perryPhone`) gives a
  push token, and a check taps a notification's Approve button through it.
- **Voice notes.** `PERRY_WHATSAPP_VOICE_WORKER` is the mobile check's fake
  worker: no ffmpeg or Whisper, five seconds slow.

## The flow, each a check

1. `pairByCode`: the pair screen, the code from `devices:pairStart` and the
   address typed. The phone gets its own `dev_` key and registers its push token.
2. `pairByQrPayload`: unpair in Settings, from the gear on Chats and confirmed
   in its action sheet (its push token goes), then the QR's
   `perry://pair` link into the code field, the scanner's own handler. The same
   install replaces its row (E8); the link never holds the owner key (E74).
3. `sendAndWatchItStream`, `steerWhileReplying`, `stopTheReply`.
4. `attachAPhoto`: through `generateUploadUrl` and `dashboard:attachStorage` (C8).
5. `voiceNoteTranscribed`: no mic in a chat; a voice note attached as a file, "Transcribing…", the transcript in
   the message and in the turn (C9).
6. `dashboardTabGoneAndNoWebView`: the tab bar is Chats, Board, To-dos and
   Library, and neither the web export nor an iPhone export (`expo export
   --platform ios`, made and deleted in the step) holds `react-native-webview`
   or `RNCWebView`.
7. `approvalOnTheBoardAfterADroppedAnswer`: an approval reaches the Board's
   Needs you lane with Decline and Allow once, though the read that brings it is
   answered with headers and no body (it used to land on "Something went
   wrong").
8. `approvalPushReachesExpo`: one push with category `perry_approval`, and
   never the command (E47).
9. `approveFromTheNotification`: the Approve button resolves it, the reply
   goes on, the notification is dismissed (E46); pressed again it says it was
   already answered on your phone (E45), and Perry records it as the phone's.
10. `approvalDockedInItsChat`: another approval in the same chat; its
    notification, opened, goes to the chat, where T3's approval card waits
    above the composer (`[data-testid="approval-dock"]`) with the command, the
    composer still under it. Its Allow once is
    recorded as the phone's, the card goes and the reply goes on.
11. `questionDockedInItsChat`: the fake agent asks nothing itself, so the
    runner asks two questions in a running `QUIET` turn (`questions:request`,
    as `apps-push` does). Its notification, opened from the Board, goes to the
    chat, where T3's question card (`[data-testid="question-dock"]`) takes the
    composer's place; a choice (Teal) and words of its own (`Your answer to
    Size`) go with Continue, and Perry has both answers.
12. The Board (`boardLanes` and the steps after it), each ending in a
    screenshot (`10-` to `17-`). `boardLanes`: a task stopped on a question
    (`FINISH blocked …`) in Needs you (made first: a running reply would hold
    the engine it needs), then a running chat in Working with a timer that
    moves between Perry's updates, and a schedule in Up next with its time.
    `boardStopsARunningItem`: the chat's row opens its work page ("Working
    for …"); Stop asks in an action sheet (drawn in the page on the web) and
    the reply stops. `boardQuestionNotCalledAnsweredFromMemory`: the proxy gives
    the phone the task's page as it was before it asked, then holds the next read
    three seconds; the question opened meanwhile is never called answered, and
    shows once Perry answers. `boardAnswersATaskFromItsSheet`: the question's row opens
    its sheet (`/ask/question:<id>`), the answer goes with Continue, and the
    task leaves Needs you for Working (or, the fake engine being quick, Done
    today). `boardPausesAndResumes`: the header's Pause and Resume, "Perry is
    paused" between, `pause:status` read back each way; Perry is resumed
    whatever happens, so later steps don't run paused.
    `oldNeedsYouLinkLandsOnTheBoard`: `/needs-you?approval=<id>` lands on the
    Board with that approval at its top, answered there. `tab()` reads a tab's
    label from its first line, since a badge adds its count under it.
13. The To-dos tab (`todosTab…` and the steps after it), each ending in a
    screenshot (`18-` to `29-`). `todosTabQuickAddReadsTheTime`: "call Sam
    2pm" in "Add a to-do" (`[data-testid="todo-add"]`) reads Today (or Tomorrow
    after 2 pm) with the time in the browser's locale in `[data-testid="todo-reading"]`.
    Add to-do puts it on `todos:board` at 2 pm on the phone's clock, in Today
    (or Later). `todosTickThenUndo`: its circle
    (`Done: “call Sam”`) moves it to Done today with `todos:setDone` sent, and
    the Undo notice (`[data-testid="todo-undo"]`) brings it back.
    `todosSwipeToTomorrowThenUndo`: made today's first if it was added for
    tomorrow, a mouse drag right across its row moves it to tomorrow at 2 pm
    (a `todos:edit` sent), and Undo puts back its time (a second one).
    `todosEditSheetRenamesAndRepeats`: its row opens the sheet (`/todo/<id>`,
    `[data-testid="todo-sheet"]`); a rejected rename keeps the new title in
    `[data-testid="todo-title"]`. After retrying and setting Every day, the
    to-do reads back as "Call Sam back" repeating `0 14 * * *`.
    `todosDeleteConfirmedThenUndo`: the sheet's Delete asks in an action sheet,
    deletes, and Undo restores it with its time and repeat.
    `todoNotificationOpensTheTab`: a to-do's notification, opened from the
    Chats tab, lands on `/todos` and scrolls to an offscreen row to highlight it.
    `todosUndoTheFirstDeleteAfterARelaunch`: the phone keeps "Buy milk" after
    switching tabs, and a reload shows it. A full swipe left deletes it, and Undo at
    once brings it back.
    `todoSheetSaysItsReadFailed`: with `todos:board` failing, a to-do's sheet
    opened cold says Perry can't show it, over the copy kept on the phone, read
    only and with no spinner; once Perry answers it can be edited. With nothing
    kept, the message shows alone.
14. The Library tab (`libraryFileMadeByPerry` and the steps after it), each
    ending in a screenshot (`30-` to `41-`). `libraryFileMadeByPerry`: the
    fake agent shows a file in its reply (`TOOL share_file {"path": …}`),
    which `library:list` has as made by Perry, from that chat; its tile
    (`[data-testid="library-file"]`) shows under Files and, with the Made by
    Perry chip, without the photo the owner sent; it opens its page
    (`/file/<id>`) with the picture, fetched with the phone's key
    (`[data-testid="library-picture"]`), and the chat it came from
    (`[data-testid="library-file-source"]`).
    `libraryFileSharedAndOpensItsChat`: Share, which on the web downloads it
    (the clicked link is recorded instead of followed), hands over the whole
    file as `perry-chart.png` (the copy the page fetched for the picture, from
    `/api/media/library/<id>` with `Authorization: Bearer <the phone's key>`);
    its source opens that chat.
    `libraryDeleteConfirmed`: Delete asks in an action sheet, and the file
    leaves `library:list` and the grid. `libraryMeetingNotesAndAsk`: a meeting
    started, transcribed, finished and written up as the pet and a runner would
    (`meetings:start`, `appendSegments`, `finish`, `claimNotes`, `finishNotes`
    with an action item) sends Meeting notes ready to the stand-in Expo; under
    Meetings (the segmented control's `[role="tab"]`) its row
    (`[data-testid="library-meeting"]`) opens `/meeting/<id>` with its summary
    and action item and who (`[data-testid="meeting-summary"]`,
    `meeting-actions`), its notes and transcript kept on the phone
    (`perry.library-meeting-pages`); Add to to-dos puts it on `todos:board`; Transcript opens
    `/meeting/<id>/transcript` with what was said; "Ask about this meeting"
    opens a new chat that starts "“Phone sync” (<when>):" with the
    question and ends with "(Meeting id: <id>)", and the fake engine answers there. `meetingNotificationOpensItsPage`: the
    meeting's notification, opened from the Chats tab, lands on
    `/meeting/<id>`; Rename (in the header, `[data-testid="meeting-menu"]`, on
    the web) renames it in place (`meetings:get` reads it back), and Delete,
    asked first, deletes it.
15. `settingsAndOnYourComputer_*`, each with a screenshot: `gearOpensSettings`
    (the gear on Chats opens Settings with its rows and where each stands, and
    On your computer lists every desktop-only area, none of them a button);
    `noPerryCommandOnAnyScreen` (the four tabs, Settings and each of its pages
    hold no "perry " followed by a command); `pagesSave` (a notification switch
    saved with `push:setPrefs`, a day more on settling read back from
    `settle:getRetention`, and Connection showing the address, how it is
    reached and the plain-http warning); `pauseRoundTrips` (Pause and Resume
    from Settings' row through its action sheet); `pairLinkToTheSamePerry` (the
    pairing link at `/pair?…`, opened while paired, says "Already paired with
    this Perry" and keeps the key and the device, and so does one without the
    server id that names the address in use); `unpairForgetsTheKey`
    (Unpair, confirmed, forgets the key, Perry keeps no push token for the
    phone, a reload stays on the pair screen; the phone pairs again for the
    rest).
16. `desktopLocalOwnerMode`: signed in with the owner key from `.env.local`;
    the tray's Needs you count and a notification follow an approval; the click
    opens its chat.
17. `desktopPairedAsADesktopDevice`: no `.env.local`, so it pairs by code as a
    desktop; Perry lists a phone and a desktop; its tray and notifications work
    on the device key; an approval answered in its chat is recorded as the
    desktop's, and Settings → Access & approvals says who answered each.
18. `revokeThePhone`: `devices:remove`, as Settings → Devices does. The app is
    back at pairing saying why; its key and its event stream are refused, its
    push tokens deleted (E6, E72); the paired
    desktop stays connected. `revokeTheDesktop`: heard with its window
    closed; opened, it is back at pairing, saying why, its address filled in.
19. `noUncaughtPageErrors`, `noKeyInLogs`.

Not checked here: a real camera scanning the QR, real push delivery through
Apple or Google, a notification shown by a phone, native action sheets, hold to
talk, and anything across a real network between two machines.

## The gaps from coverage.md

[coverage.md](coverage.md) lists every feature, contract item and edge case of
the apps plan and where it is. Two more checks cover what it found missing
or unchecked. Each runs on a Perry of its own and writes `result.json` to its
output folder:

```bash
bun artifacts/apps-integration/desktop-gaps.ts /tmp/perry-desktop-gaps    # Linux, the desktop room as above
bun artifacts/apps-integration/contract-gaps.ts /tmp/perry-contract-gaps  # Linux or macOS
```

- `desktop-gaps.ts`: the desktop app, signed in with the owner key, and the
  windows its dashboard opens. A link to another site inside one goes to the
  browser (a stand-in `xdg-open` records it), not into the app (E56). They
  close with the main window (E69). A file from Perry is saved to Downloads,
  numbered beside one of the same name, with a notification that opens it, and
  a window opened only for the file closes (E57). A question in the oldest of
  twelve busy chats is notified; the app used to search only the first ten.
- `contract-gaps.ts`: no desktop app or phone, only their calls.
  - A code made for a phone does not pair a computer and stays usable for the
    phone (C2).
  - The event stream refuses no key and a wrong one (C6).
  - A slow reply nobody saw and a due to-do are pushed, without their words
    when previews are off (C11).
  - Expo's receipts calling the phone gone delete its token (C10, E42).
  - `perry remote`, against a stand-in `tailscale`, sets up `serve`, prints the
    address, shows it in `perry status` and first on the pairing QR, and
    `perry remote off` takes it away (C12).
