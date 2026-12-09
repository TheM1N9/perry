# One desktop app, end to end

`run.ts` checks that Perry's desktop app is the one Electron process on a
computer: the Notetaker works with the pet's window off, the pet is a window
of the same process, closing the main window keeps meetings and notifications
going, and `perry start` starts no second Electron.

It runs a fresh production Perry (the real runner, the fake Grok agent from
`../engine-acp/fake-agent.ts`), and the real desktop app (`pet/ --desktop`) in
the display, session bus and notification daemon of `../desktop-app/room.ts`.
The microphone is a public-domain recording (`jfk.wav`, pinned by SHA-256)
through Chromium's fake capture device (`PERRY_PET_FAKE_MIC`); speech is
written down by real Whisper **tiny** (downloaded once; `PERRY_E2E_MODELS`
keeps it between runs). So it says nothing about the default model's speed or
a real microphone.

Linux only, with what `../desktop-app/README.md` lists. It refuses a checkout
with a `.env.local`, and writes a throwaway one while it runs.

```bash
pnpm build
bun artifacts/one-app/run.ts /tmp/perry-one-app     # PERRY_E2E_XVFB=/path/to/Xvfb if it is not on PATH
```

The output folder gets `result.json` (each check and what it saw) and
`meeting-notes.png`, the meeting's page in the app's window.

## How it could fail

Written before the checks; each is one, unless marked.

The Notetaker without the pet (`aMeetingRecordsAndWritesNotesWithOnlyTheApp`)
1. The dashboard's Take notes says no computer is there to listen, because
   only the pet's page used to check in (`thePetIsOffAndPerryStillSeesTheApp`).
2. Nothing answers the listening request: it waited for the pet's page.
3. Answering it turns the pet on, or brings up his window.
4. The fake microphone's words never reach the transcript.
5. The dashboard's Stop is not heard, so the meeting never ends.
6. The notes are never written, or the notes page is empty.
7. The menu's Take meeting notes and Stop notes are missing with the pet off,
   or do nothing (`theMenuStartsAndStopsTheNotetaker`).

The pet as a window (`thePetTogglesInTheSameProcess`, `noLeakAfterTogglingThePet50Times`)
8. Show pet starts another process, or leaves a window loaded when off.
9. The choice is not kept in desktop.json.
10. Fifty toggles leave listeners on ipcMain, app, screen, powerMonitor or
    nativeTheme, web contents or windows, or grow the main process's heap by
    8 MB or more after garbage collection.

The window closed (`closingTheWindowKeepsMeetingsAndNotificationsAlive`)
11. The app quits with its window, or loses its tray.
12. No notification comes for an approval.
13. A meeting cannot be taken, or opens the window.

`perry start` (`perryStartStartsNoSecondElectron`)
14. With the desktop app running, `perry start` (scripts/pet.ts `resume`)
    launches Electron from the checkout as well.
15. An older `perry start`, which launches it regardless, leaves a second
    process, or turns the pet on.
16. `perry stop` quits the desktop app.
17. With nothing running and an installed app recorded, `perry start` starts
    Electron from the checkout instead of that app, or starts it twice.
18. The app does not say it is running (`holder` in desktop.json), or says so
    after it quit.

Not checked here (needs a built installer or a real Mac):
- Perry.app opened while Electron from the checkout runs: that one hands over
  and quits (`app.isPackaged` is true only in a built app).
- The installed app recording itself (`installed`), and `open -g -a` on a Mac.
- Microphone and screen-recording permissions.
