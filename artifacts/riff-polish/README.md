# Riff: the model picker, dictation and ⌥M, end to end

`run.ts` starts a fresh Perry from the production build (temporary `PERRY_HOME`,
a spare port, the real runner driving the fake Grok agent from
`../engine-acp/fake-agent.ts`), then:

- **The model picker**, in headless Chrome. A second computer's row gives the
  owner four engines and 18 models, the long flat list that was the complaint.
  The check opens Riff's model chip and the chat composer's, and on a phone-sized
  screen the bottom sheet.
- **Dictation, in the real desktop app** (`pet/ --desktop`) on a display, session
  bus and notification daemon of its own (`../desktop-app/room.ts`). The
  microphone is a public-domain recording (`jfk.wav`, pinned by SHA-256), played
  through Chromium's fake capture device (`PERRY_PET_FAKE_MIC`). The speech
  model is Whisper tiny, which starts out missing: the check downloads it from
  inside the app, as the owner would.

```bash
pnpm build
pnpm --dir pet install
PERRY_E2E_BROWSER=/usr/bin/google-chrome PERRY_E2E_XVFB=/path/to/Xvfb bun artifacts/riff-polish/run.ts /tmp/perry-riff-e2e
```

`--picker-only` (and any platform but Linux) runs only the picker half: no
display, Electron or network download needed. Like the other desktop checks it
refuses a checkout with a `.env.local`, writes a throwaway one while the
desktop app runs, and deletes it at the end. It never uses your microphone,
display, session bus, `~/.perry` or Perry.

The output folder gets `result.json` (each check and what it saw) and
screenshots: `picker-desktop.png`, `picker-search.png`, `picker-recent.png`,
`picker-phone.png`, `composer-picker.png`, `mic-tooltip.png`,
`model-missing.png`, `dictation-words.png` and `mic-denied.png`. The exit code
is 0 only when every check passed.

## How it could fail

Written before the checks; each is a check in `run.ts`.

The picker
1. It opens on another engine than the chat's, or as one long list taller than the screen (`pickerOpensOnTheCurrentEngine`).
2. Search misses a model, only looks in the open engine, or needs the words in order (`searchFiltersAcrossEngines`).
3. Arrow keys and Enter don't pick, Escape with a search closes the menu instead of clearing it (`keyboardPicksAModel`).
4. A model can't be reached at all, by tab or by search (`everyModelIsReachable`).
5. The models picked lately aren't offered first, or the thinking levels moved (`recentModelsComeFirst`).
6. On a phone the sheet covers the screen, scrolls sideways, raises the keyboard on open, or has targets under 44 px (`phoneSheetFitsTheScreen`).
7. The chat composer still has the old picker (`composerUsesTheSamePicker`).

Dictation and the shortcut
8. Nothing on screen says what ⌥M does, or the label is a Mac's on Linux (`theShortcutIsShownWhereItIsUsed`).
9. With no speech model, the mic fails with a vague error, starts listening anyway, or tells the owner to run a command (`theMissingModelIsOfferedInTheApp`).
10. The download never finishes, or shows no progress, and dictation still can't start after it.
11. The words appear only after listening stops, never appear, or never reach the document's editing session (`dictationWritesTheWordsAsYouTalk`).
12. ⌥M doesn't stop listening.
13. On a Mac, ⌥M types "µ" into the document instead of starting dictation (`macOptionMDoesNotTypeMicro`, with the key event Chrome on a Mac sends).
14. A denied microphone leaves the mic spinning or says nothing useful (`aDeniedMicrophoneSaysWhatToDo`).

## What stands in for what

- **Engines.** Only the fake Grok runs. Claude, Codex and Antigravity are
  another computer's last report (a second `runners` row), which is all the
  picker reads.
- **Writing the words into the document.** That is Perry's turn: the model
  cleans the dictation and appends it with `brain_append`. The fake agent doesn't
  edit documents, so the check stops where dictation's part ends: the words shown
  in the document's ghost text while listening, then sent as "New speech" into
  its editing session.
