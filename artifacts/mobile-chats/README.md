# The phone app's New chat and Chats, end to end

An on-demand check of `mobile/`'s New chat and Chats. It runs the app's Expo web export in
headless Chrome against a fresh production Perry
(temporary `PERRY_HOME`, a spare port). Perry's real runner drives the fake Grok
agent, and `fake-voice-worker.mjs` stands in for the voice-note worker (no
ffmpeg, no Whisper, five seconds slow, so "Transcribing…" can be seen). No model
is called.

```bash
pnpm build
pnpm --dir mobile install
bun artifacts/mobile-chats/run.ts node_modules/.cache/mobile-chats
```

The app pairs as a phone through its own pair screen, typing a code from
`devices:pairStart` and the address, so every call carries the phone's own
device key. A small proxy serves the export and Perry from one origin, as a
browser needs. It can also cut one send's answer mid-body (E30) or answer 502
for everything (a cold start without Perry), or hold the chat list's pages (a cold start
while Perry's list comes). `PERRY_E2E_SERVER=<checkout>` runs
another checkout's build instead of this one's. `PERRY_E2E_WEB` reuses a web
export, and `PERRY_E2E_BROWSER` picks the Chrome binary. Chrome and the taps it takes are in `phone.ts`, which
`../apps-integration/run.ts` uses too. The result is
`result.json` plus screenshots in the output folder. The exit code is 0 only
when every check passed.

The web target can't show photos inside messages, because React Native Web's
`Image` sends no `Authorization` header. iOS and Android do send it, so this
check reads attachments from Perry's tables instead.

## What could go wrong, and the check for it

- Pairing doesn't give the phone a key of its own → `pairedAsAPhoneWithItsOwnKey`.
- The list loads everything at once, skips or repeats chats between pages, or
  search finds nothing → `listFirstPageIs30` (the first `listChatsPage` asks
  for 30), `listPagesInOnScrollWithoutGapsOrRepeats` (71 chats, the oldest at
  the end, no title twice), `searchFindsByTitle`.
- A reply only shows when it is finished → `replyStreamsLive`.
- Opening a chat waits on Perry although the phone could have it ready, or a chat
  opened again loads all over → `prefetchedChatOpensWithItsMessages` (the top of
  the list is made ready in memory; the proxy holds the chat's own reads eight
  seconds, and its messages are visible, not only there at opacity 0, within 1.5 s
  with no loading line or Loading/Opening spinner), `chatOpenedAgainPaintsAtOnce`
  (back and in again, still held).
- A word the vault hides still shows from memory → `vaultChangeEmptiesWhatMemoryHeld`
  (a chat held in memory, a value saved from it with Perry's reads held back: it
  opens without the word, then shows Perry's answer with it hidden),
  `streamBackAfterMissedChangeEmptiesWhatMemoryHeld` (the change stream cut at the
  proxy while the vault hides another word, then let back: the same).
- A message sent during a reply waits silently, or starts a new turn →
  `sendingWhileReplyingSteers` (it joins the running reply).
- Stop doesn't stop, or leaves the live reply on screen → `stopEndsTheReply`.
- A finished reply blinks out, or shows twice, while its saved copy comes →
  `finishedReplyNeitherBlinksNorDoubles` (the proxy holds the chat's messages back, and
  every frame must show the words exactly once).
- What was typed and not sent is gone after leaving the chat and coming back →
  `draftKeptWhenComingBack`.
- A failed turn shows nothing, or a raw error → `turnErrorShownWithCopy`.
- Files go through the old upload path, or don't reach the message →
  `photoAndFileAttachedFromStorage` (generateUploadUrl, then attachStorage with
  the message's key).
- A chat still has the mic (it is Riff's only) → `noMicInAChat`.
- A voice note attached as a file shows no "Transcribing…", or its transcript never
  reaches the turn → `voiceNoteShowsTranscribing`, `voiceNoteTranscribedThenTurn`.
- The app opens on an old chat after a long time, or on New chat after a short one, or
  New chat has tabs under it → `opensWhereItWasThenOnNewChat` (the page stands in for
  the phone with `window.__perryPhone.opens`; what it kept is made 5 or 16 minutes old
  before the app starts), `backAfterAQuarterHourIsNewChat` (left in the background);
  New chat can't be left → `backFromNewChatIsChats`; it takes the place of what a
  notification is about → `notificationOpensWhatItIsAbout`; it takes away an answer half
  written → `halfWrittenAnswerStaysOpen`.
- What was typed in New chat is gone after a restart → `draftSurvivesARestart`.
- A long message is squeezed between the buttons, hides its own lines, or moves the
  buttons → `longMessageGoesOverTheRowOfControls` (and back on one line when emptied).
- The settings offer a model Perry doesn't have → `settingsOfferOnlyWhatPerryReports`;
  what was chosen doesn't go with the first message → `firstMessageTakesTheSettingsAlong`
  (the chat's model, thinking and access in Perry's tables); an open chat's settings
  change nothing → `openChatsSettingsChangeThatChat`.
- Full access stays on for the next new chat → `fullAccessIsNotCarriedOver`.
- A first message Perry refused is taken back, and the next one in that chat goes without
  what was picked; or every later one brings the picks back over a change made since →
  `takenBackFirstMessageLeavesItsPicks`.
- With two computers, one's models include an engine that can't answer there, so a tap
  on them does nothing; or the choice of computer goes away with the other computer →
  `computerOffersOnlyWhatAnswersThere`.
- A project can't be made on the phone, or isn't chosen once made → `projectMadeAndShown`
  (its name and instructions in Perry's tables).
- A chat started from a project's chats isn't in it, or the question doesn't name it →
  `newChatStartsInTheProject`; the next one from elsewhere is in it too →
  `projectIsNotCarriedOver`.
- The pill shows other projects' chats, only filters what was loaded, or leaves the list
  empty until Perry answers → `pillNarrowsChatsToTheProject` (the argument at the proxy),
  `projectsChatsShowAtOnce` (Perry's list is held back).
- A row doesn't say its project, or only once Perry has answered → `rowsSayTheirProject`.
- A chat can't be moved, or Undo leaves it moved → `moveWithUndo`, or leaves it on the
  project's computer → `undoGivesTheChatItsComputerBack`; renamed →
  `renameFromTheMenu`; a name changed elsewhere meanwhile is overwritten →
  `renameSaysItChangedMeanwhile`.
- Settling from the menu leaves the settled chat open, or has no Undo →
  `settleFromTheMenuGoesBackWithUndo`.
- Instructions can't be changed, or typed ones go without a word →
  `instructionsSavedAndAskedAbout`; deleting a project takes its chats along, or leaves
  Chats empty on it → `deletedProjectKeepsItsChats`.
- A project whose chats are all settled says it has none, shows no way to them, or lists other
  projects' settled chats; a search in it says no chat has the words → `projectLeadsToItsSettledChats`.
- A name refused once is refused again when saved on purpose → `savingTheNameAgainMeansIt`.
- A new chat's project is deleted before its message goes, and the message is stuck →
  `messageForADeletedProjectStillGoes`.
- A Perry from before these settings shows a broken control, or refuses the message →
  `olderPerryHidesWhatItCantServe` (the proxy answers 404 to the four reads, and refuses
  the list one project's chats).
- A message written without a connection is lost, refused, sent twice, or overtakes the
  one before it → `offlineMessagesWaitAndGoInOrder` (two, with the app closed and
  opened again meanwhile).
- The answer to a send is lost, and the app sends the message again or drops
  it → `lostAnswerSendsOnceByRequestId` (the proxy cuts the answer mid-body:
  one `sendChat`, then `sendReceipt`), `noDuplicateOnScreen` (a double tap
  too).
- Going to the background mid-reply doubles the text or the message →
  `backgroundRecoveryNoDuplicates`.
- A long chat loads all at once or can't reach older messages, or there is no
  way back down → `longChatPagesOlderMessages` (the first `getChatMessages`
  asks for 50, scrolling up asks for more, and the top shows the first message
  and "The start of this chat"; the list renders only the rows near the screen,
  so the pages are read at the proxy), `jumpToLatestShownWhenScrolledUp`.
- A chat waiting on an approval looks like any other → `approvalChatShowsApprovalFirst`
  (`RUN <command>` with supervised access; its row says "Approval" and "Perry wants
  to run a command" first, screenshot `12-approval-first`).
- What waits on the owner is a tab away, or the banner stays when nothing does →
  `needsYouBannerCountsAndOpensTheBoard` ("Needs you · 1 thing is waiting" opens
  the Board, screenshot `13-board-from-banner`), `needsYouBannerHiddenWhenNothingWaits`
  (back through the Chats tab).
- A cold start shows a spinner although the list is kept → `coldStartPaintsKeptListBeforeLiveOne`
  (the proxy holds Perry's list pages four seconds; the kept rows and the thin line
  show before any page is answered, with no spinner).
- Opening the app without Perry shows nothing, or doesn't say why →
  `offlineColdStartShowsLastList` (the kept list, and the header saying Perry is restarting: the stand-in answers 502);
  `offlineWithoutKeptListShowsNoSpinner` with nothing kept (visible spinners only:
  hidden screens in the page keep their own).
- A message's words stay on the phone after Perry's vault redacted them →
  `keptListHoldsNoMessageWords` (the kept list has no previews, and a copy an older
  build kept with them shows none and is saved again without them);
  `vaultChangeDeletesWhatThePhoneKept` and `streamBackDeletesWhatThePhoneKept` (every copy
  is gone while Perry's new answer is held back, then back without the hidden words).
- The app opened again on a chat shows it blank until Perry answers →
  `relaunchShowsTheChatsLastWordsAtOnce` (Perry's answers held 9 s).
- The phone keeps more than it says: other chats, files, tools' output, whole histories →
  `keepsOnlyTheLastFiveChatsNewestWords` (at most 20 messages and 30,000 letters of each, and
  no words anywhere else in its storage); any of it after unpairing → `unpairingLeavesNoWords`.
- Any uncaught error in the page → `noUncaughtPageErrors`.
