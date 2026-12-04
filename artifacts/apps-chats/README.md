# The phone app's chat edge cases, end to end

An on-demand check of the apps plan's chat edge cases (E23–E39, E49–E54) that
`../mobile-chats` does not already drive. Like that check, it runs `mobile/`'s
Expo web export in headless Chrome (a fake microphone) against a fresh
production Perry (temporary `PERRY_HOME`, a spare port), with Perry's real
runner driving the fake Grok agent. No model is called. Here the voice-note
worker is `failing-voice-worker.mjs`, which always fails, so the failure path
can be seen.

```bash
pnpm build
pnpm --dir mobile install
bun artifacts/apps-chats/run.ts node_modules/.cache/apps-chats
```

`PERRY_E2E_WEB` reuses a web export, `PERRY_E2E_BROWSER` picks the Chrome
binary, and `PERRY_E2E_SERVER=<checkout>` runs another checkout's build. Chrome
and the taps it takes come from `../mobile-chats/phone.ts`. The output folder
gets `result.json` and screenshots. The exit code is 0 only when every check
passed.

A proxy serves the export and Perry from one origin, as a browser needs. It can
cut an upload partway through, leave uploads unanswered, hold the answer to a
send that Perry did get, answer `/api/version` with another `apiVersion`, and
answer 502 to everything (a cold start without Perry). A page reload stands in
for the app being killed: nothing in memory survives it.

## What could go wrong, and the check for it

- Perry's chats with other people look like the owner's, or can be written in →
  `guestAndGroupChatsLabelledReadOnly` (the list says "Guest · read only" and
  "Group · read only"), `guestChatReadOnly` (no composer).
- Job and project chats aren't labelled, or a Riff document's editing chat
  shows → `jobAndProjectLabelledRiffHidden`.
- The list shows bare coloured dots, or nothing tells a finished reply from a
  read chat → `statesInWordsNotDots` (Failed in red, Done with a check and the
  title bold until opened, nothing for a read chat), `workingShowsSpinnerAndWord`.
- A reply that finished while the app was closed goes unnoticed →
  `unseenReplyBadgesTheChatsTab`.
- A long reply redraws on every chunk → `liveReplyRedrawsAtMostTenTimesASecond`
  (counts the live reply's DOM changes for 3 seconds).
- `perry://chat/<id>` or `perry://approval/<id>` opens the wrong screen →
  `deepLinksOpenTheItem` (the same routes, loaded fresh).
- Too many files, a file over 50 MB or an empty message gets as far as an
  upload → `limitsSaidBeforeUpload` (11 files: 10 kept and the limit named;
  51 MB: refused by name; no Send button without text; no upload address asked).
- An upload cut off partway fails the message, or starts over with a new
  address → `cutUploadRetriedOnTheSameAddress` (the second POST goes to the same
  ticket a second later; one `generateUploadUrl`).
- An app killed mid-upload loses the message, or shows it as sending forever →
  `killedUploadNotSentInTheList`, `killedUploadFailedWithRetry` ("The app closed
  before this was sent.", Retry; in a browser the file may be gone with the
  page, which it then says).
- An app killed after Perry got the message, before its answer came, offers it
  again or shows it twice → `closedBeforeAnswerShownOnceNotUnsent` (sendReceipt
  answers on the next launch).
- A voice note whose transcription fails loses the audio, or Perry pretends to
  have heard it → `failedTranscriptionKeepsAudioAndTellsPerry` ("Transcribing…",
  then the audio still attached and "Voice transcription unavailable" in the
  message Perry gets).
- Dark mode is unreadable, or touch targets are small →
  `lightAndDarkWith44PointTargets`.
- A server or app too old says nothing useful → `versionMismatchSaysWhichToUpdate`
  ("Update the app", "Update Perry on your computer").
- A cold start without Perry shows nothing, or lets a stale chat be opened →
  `offlineColdStartListReadOnly`.
- Any uncaught error in the page → `noUncaughtPageErrors`.

Backgrounding mid-reply, the lost answer to a send ("Checking…"), double taps,
steering, stop, paging a long chat and jump to latest are in `../mobile-chats`.
