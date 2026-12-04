# Desktop app, end to end

`run.ts` starts a fresh Perry from the production build with the real runner
(the engine is the fake agent, `../engine-acp/fake-agent.ts`), then the real
desktop app (`pet/`, with `--desktop`) against it, and drives the app's main
process through the inspector. Notifications go to a stand-in notification
daemon (`notifications.py`) on a private D-Bus, which records what was shown
and clicks it the way a desktop would.

Linux only. It needs `Xvfb`, `dbus-daemon`, `gdbus`, Python's `gi`, and the
pet's packages (`pnpm install --dir pet --frozen-lockfile`). It never uses your
display, session bus, `~/.perry` or `.env.local` (it refuses to run in a
checkout that has one, and writes a throwaway one).

```bash
pnpm build
bun artifacts/desktop-app/run.ts /tmp/perry-desktop-e2e        # PERRY_E2E_XVFB=/path/to/Xvfb if it is not on PATH
bun artifacts/desktop-app/run.ts /tmp/perry-desktop-e2e talk   # only hold-to-talk
```

Every app it starts hears a public-domain recording (`jfk.wav`, pinned by
SHA-256) in place of a microphone, never the computer's own. Hold-to-talk's
checks (`talk.ts`) press real keys on the private display (`keys.py`, XTest)
and have real Whisper (the tiny model) write the recording down. The recording
and the model are downloaded; `PERRY_E2E_MODELS=<dir>` keeps the model between
runs.

The output directory gets `result.json` (each check and what it saw) and
screenshots of the window.

## How it could fail

Each line is a check unless marked. 1 to 28 were written before the harness;
hold-to-talk's, 29 to 40, alongside its checks.

Signing in
1. The window shows the locked screen, or a blank page, instead of the dashboard.
2. The key stays in the address after signing in.
3. The key appears in the app's output or in Perry's logs.
4. The owner rotates the key and the app keeps the old one, or Settings' own
   rotation reloads the page the owner is on.

Tray
5. An item is missing, or the Needs you count does not follow approvals as they come and go.
6. Needs you opens the wrong page, or nothing when the window was closed.
7. Pause or Resume does not reach Perry, or the label does not follow it (including a pause made elsewhere).
8. Desktop pet on makes no pet window; off leaves one loaded.
9. Open at login writes nothing, or leaves it behind when unticked.
10. Quit leaves a process running.

Notifications
11. A new approval, question or finished reply shows none while the window is closed or unfocused.
12. One is shown for what was already waiting when the app opened, or twice for the same thing.
13. One is shown while the owner is looking at the window.
14. A click does not open that item, in particular with the window closed.
15. One stays up after its approval was answered elsewhere.
16. A command's text, which can hold a secret, is put in a notification.

Lifecycle
17. A second launch starts a second app, or does not bring the window back.
18. A login start (`--hidden`) opens a window.
19. The window comes back at another size or place after a restart.
20. A window saved on a screen that is gone opens out of reach.
21. With Perry stopped: a browser error page; Start does nothing; the window does not move on once Perry is up.
22. Perry stops while the app is open and the tray keeps old state, or it never reconnects.
23. With no tray (GNOME without AppIndicator) there is no way to the menu, or closing the window leaves an unreachable app.
24. Opening and closing the window many times piles up listeners.

A paired computer (the server's `devices:redeem` and `/api/version` are stood
in for by a proxy here, as they are another change)
25. No pairing screen; a wrong code says nothing.
26. The device key is not saved, or the file can be read by others.
27. A different Perry at the same address is sent the key.
28. A removed device keeps its key instead of going back to pairing.

Hold-to-talk (`talk…` checks)
29. The keys are not registered, or the tray does not say which they are.
30. Holding them records nothing, the pill does not show or takes the focus,
    its waveform does not move, or letting go does not send the words.
31. What is said goes to a new chat although one is open, or to the wrong one.
32. A tap sends something, or Esc does not cancel (with the keys still held).
33. A second press while the last is on its way starts another recording or is
    silently dropped.
34. With no hold (the tray, the pill's tick) there is no way to send.
35. A refused, missing or silent microphone sends something, or says nothing
    that helps.
36. Words are lost when Perry is not running as they are sent.
37. Keys changed in Settings are not taken, or the old ones are kept as well.
38. Keys another app holds leave no way to talk; on Wayland nothing says why
    there is no hotkey.
39. Talking many times piles up windows or listeners; quitting mid-recording
    leaves a process.
40. A different Perry at a paired address is sent the key when talking (checked
    in the pairing step).

Not checked here: holding the keys on macOS and Windows, the macOS microphone
prompt, a real Wayland session, a real microphone, how a real tray draws and is
clicked (Xvfb has none), the macOS notification permission prompt, Windows
toasts and their app id, opening at an actual login, macOS and Windows login
items, and pairing across a real network.
