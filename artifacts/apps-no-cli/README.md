# No CLI: the apps do what `perry` did

People using Perry never open a terminal. This check drives everything that used
to need the `perry` command from the apps instead, against one throwaway Perry
run by the real supervisor (`perry run`, as the login service runs it), with the
real desktop app (`pet/ --desktop`) on a display, session bus and notification
daemon of its own (`../desktop-app/room.ts`).

```bash
pnpm build
pnpm install --dir pet --frozen-lockfile
bun artifacts/apps-no-cli/run.ts /tmp/perry-no-cli-e2e     # PERRY_E2E_XVFB=/path/to/Xvfb if it is not on PATH
```

The output folder gets `result.json` (each check, what it saw, the commands the
desktop app ran, the supervisor's own log lines) and screenshots of Settings →
Devices. The exit code is 0 only when every check passed. Linux only, with what
`../desktop-app/README.md` lists. Like the other desktop checks it refuses a
checkout with a `.env.local`, and writes a throwaway one while it runs.

## What stands in for what

- **The `perry` launcher** (`$PERRY_HOME/bin/perry`, which `perry setup`
  writes and the desktop app runs): `start` starts the real `bun
  scripts/perry.ts run` in the background and `stop` stops it, as the service
  would; `running` says which; `logs` shows that supervisor's output; `doctor` is the real `perry
  doctor --machine`. `update --from-app` only says it is current: a real one would move
  this checkout. Every call but `running` is noted, and checked.
- **Tailscale.** A fake `tailscale` (`fake-tailscale.ts`) is first on PATH for
  Perry, so nothing reaches the real tailnet. It is signed in with HTTPS
  certificates and keeps what `serve` sets in a file.
- **The browser.** `shell.openExternal` is replaced in the app, to record the
  address Open in browser opens.

## How it could fail

Written before the check; each is asserted in `run.ts`.

The desktop app's menu (Perry's computer)
1. Opening the app doesn't start Perry, or the window never signs in after; or the menu speaks of a second Perry (is running, Start, Stop).
2. Open in browser offered before Perry answers.
3. Restart stops Perry and never starts it, or the window stays on its starting screen.
4. Perry ends and nobody brings him back, or the page on screen goes; or one the owner stopped in a terminal is started under them, or takes the desktop app with him.
5. Update runs `perry update` though Perry updates himself (then Settings → General → Updates is the place, with its wait-until-free and roll-back), or does not run it when he can't.
6. After an update Perry stays stopped, or no notification says how it went.
7. Show logs or Check for problems opens nothing, or shows the key, or runs the wrong command.
8. Open in browser opens an address that doesn't sign in, or the key goes to a server (it must stay in the fragment).

Let other devices reach Perry (Settings → Devices)
9. The switch doesn't change `.env.local`, or writes a second PERRY_HOST line.
10. Perry isn't restarted, so it keeps listening where it was; or the whole of Perry (the runner too) is stopped.
11. Turned on, nothing on the network can reach Perry; turned off, something still can.
12. A paired phone's key can open Perry to the network, or to the tailnet.

Reach Perry from anywhere
13. `tailscale serve` isn't set, or points somewhere other than Perry's port.
14. What Perry set isn't noted, so it can't be taken away again; or Turn off leaves it.
15. The phone's pairing code doesn't name the https address first.

The apps' text
16. Any `run perry …`, `perry <command>` or `.env.local` instruction left in the built dashboard, the desktop app's
    files, or the phone app's source (comments aside).
17. The key in the app's output or the supervisor's log.

Not checked here: real Tailscale (its admin console, a real certificate, Linux's
operator permission), a real `perry update` moving a checkout (the dashboard's
own update flow has its own checks), and macOS or Windows service managers.
