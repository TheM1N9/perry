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
checkout that has one, and writes a throwaway one). The installed app is
`pet/` copied away from the checkout and started at the installer's entry, not
a built package.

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

The room (display, bus, notification daemon) and the app's launcher are in
`room.ts`, which `../apps-integration/run.ts` uses too.

## How it could fail

Each line is a check unless marked. 1 to 33 were written before the harness,
34 to 45 came out of review, and hold-to-talk's, 46 to 57, were written
alongside its checks.

Signing in
1. The window shows the locked screen, or a blank page, instead of the dashboard.
2. The key stays in the address after signing in.
3. The key appears in the app's output or in Perry's logs.
4. The owner rotates the key and the app keeps the old one, or Settings' own
   rotation reloads the page the owner is on, including when the server's
   `perry pet reload` arrives after the app already read the new key. The
   other way round, `perry update`'s reload no longer loads the page.

Tray
5. An item is missing, or the Needs you count does not follow approvals as they come and go.
6. Needs you opens the wrong page, or nothing when the window was closed.
7. Pause or Resume does not reach Perry, or the label does not follow it (including a pause made elsewhere).
8. Show pet on makes no pet window; off leaves one loaded.
9. Open at login writes nothing, or leaves it behind when unticked. In an
   AppImage it names the temporary mount instead of the file (`$APPIMAGE`), or
   takes an `$APPIMAGE` inherited from another program.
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
21. With Perry stopped: a browser error page; Try again does nothing; the window does not move on once Perry is up.
22. Perry stops while the app is open and the tray keeps old state, or it never reconnects.
23. With no tray (GNOME without AppIndicator) there is no way to the menu, or closing the window leaves an unreachable app.
24. Opening and closing the window many times piles up listeners.

Installed on Perry's computer (`pet/` away from any checkout)
25. It cannot find the owner key, though `perry setup` wrote the `perry`
    command naming the checkout; or it only finds it after a restart.
26. A later change to the checkout's `.env.local` (a rotated key) is not read.
27. It copies the owner key into Perry's folder or its own profile.

A paired computer (the real `devices:redeem`, `/api/version` and device
sessions; a pass-through on the laptop's address only records what is sent)
28. No pairing screen; a wrong code says nothing.
29. The device key is not saved, or the file can be read by others.
30. It pairs as something other than a desktop, or the window gets the owner's
    session or none instead of a device session.
31. Pairing the same install again leaves two devices.
32. A different Perry at the same address is sent the key or the session.
33. A removed device keeps its key instead of going back to pairing.

Raised in review (CodeRabbit on #421)
34. A deleted chat's reply notification stays up.
35. Closing and reopening the pairing screen lets a second pairing be sent.
36. A start that failed half way leaves the app counted as on, so the next
    `perry desktop` does nothing.
37. A `perry start` still running when the connection changes writes over the
    new one's screen.
38. `perry update`'s reload keeps the old build when it is the first to see a
    new key.
39. One failed read, the stream still up, is never asked again; a stream that
    ends right after its headers is asked again every second.
40. A `%` in the program's path breaks the Linux login entry.
41. `perry-box:80` is turned into Perry's own port.
42. A saved window wider than the screen comes back off it; a save that fails
    stops the app.
43. The pet on a device key loads from, or stays up on, another Perry at that
    address.
44. The pet's links open in the app's window when the app is on another Perry.
45. The hotkey that brings the pet back is not heard, or one he was sent home
    from starts the microphone later.

The window's own title bar (none for a dashboard that makes room, as T3 Code's app)
46. The window keeps a title bar this dashboard makes room for, or the options for
    macOS, Windows or Linux differ from what window.js should make.
47. A top bar does not drag the window, or a button in it does (a real X press on
    the bar's middle reaches the page, or one on the sidebar toggle does not).
48. The bars run under the caption buttons, or the buttons keep the light theme's
    colours on a dark page.
49. On macOS the name sits under the traffic lights, or is not level with them;
    folded to icons the top bar's toggle is under them; full screen keeps the room.
50. A browser sees any of it: a mark, a drag region or other spacing.
51. An older Perry (no `desktopFrame` in /api/version) gets a window without a title
    bar, or a window-only app loses its menu; going back and forth is not remembered.

Hold-to-talk (`talk…` checks)
52. The keys are not registered, or the tray does not say which they are.
53. Holding them records nothing, the pill does not show or takes the focus,
    its waveform does not move, or letting go does not send the words.
54. What is said goes to a new chat although one is open, or to the wrong one.
55. A tap sends something, or Esc does not cancel (with the keys still held).
56. A second press while the last is on its way starts another recording or is
    silently dropped.
57. With no hold (the tray, the pill's tick) there is no way to send.
58. A refused, missing or silent microphone sends something, or says nothing
    that helps.
59. Words are lost when Perry is not running as they are sent.
60. Keys changed in Settings are not taken, or the old ones are kept as well.
61. Keys another app holds leave no way to talk; on Wayland nothing says why
    there is no hotkey.
62. Talking many times piles up windows or listeners; quitting mid-recording
    leaves a process.
63. A different Perry at a paired address is sent the key when talking (checked
    in the pairing step).

Not checked here: how macOS draws the traffic lights and zooms on a double-click (its layout is drawn on Linux, marked as on a Mac), Windows' caption buttons, the paired app's five-minute check-in (only the one on
connecting), letting go of the hotkey before the pet's page is there, the 15
seconds after which a waiting talk is dropped, a device-key pet's meeting
calls to another Perry, how a real tray draws and is clicked (Xvfb has none),
holding the keys on macOS and Windows, the macOS microphone prompt, a real
Wayland session, a real microphone, the macOS notification permission prompt,
Windows toasts and their app id, opening at an actual login, macOS and Windows
login items, a built installer or AppImage, and pairing across a real network.
