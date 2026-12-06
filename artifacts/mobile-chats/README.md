# The phone app's Chats tab, end to end

An on-demand check of `mobile/`'s Chats tab. It runs the app's Expo web export in
headless Chrome, which has a fake microphone, against a fresh production Perry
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
- What was typed and not sent is gone after leaving the chat and coming back →
  `draftKeptWhenComingBack`.
- A failed turn shows nothing, or a raw error → `turnErrorShownWithCopy`.
- Files go through the old upload path, or don't reach the message →
  `photoAndFileAttachedFromStorage` (generateUploadUrl, then attachStorage with
  the message's key).
- A voice note never stops recording, shows no "Transcribing…", or its
  transcript never reaches the turn → `voiceNoteShowsTranscribing`,
  `voiceNoteTranscribedThenTurn`; sliding left sends anyway →
  `slideLeftCancelsVoiceNote`.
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
  `offlineColdStartShowsLastList` (the kept list and "Can't reach");
  `offlineWithoutKeptListShowsNoSpinner` with nothing kept (visible spinners only:
  hidden screens in the page keep their own).
- A message's words stay on the phone after Perry's vault redacted them →
  `keptListHoldsNoMessageWords` (the kept list has no previews, and a copy an older
  build kept with them shows none and is saved again without them), and
  `noSavedMessageWordsOnTheDisk` (none of the chats' saved words, theirs or
  Perry's, anywhere in the phone's kept storage after chats were made ready and opened).
- Any uncaught error in the page → `noUncaughtPageErrors`.
