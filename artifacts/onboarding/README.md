# First run on a computer with nothing on it

An on-demand check that someone who has never touched a terminal can install
the Perry desktop app and get to a first answered chat with buttons alone.

```bash
pnpm install && pnpm --dir pet install
# /tmp is often a RAM disk: give the room a folder on the same disk as pnpm's store.
TMPDIR=~/.cache/perry-onboarding-e2e bun artifacts/onboarding/run.ts /tmp/perry-onboarding   # PERRY_E2E_XVFB=/path/to/Xvfb if it is not on PATH
```

Linux only, like `../desktop-app` (it needs what that README lists: `Xvfb`,
`dbus-daemon`, Python's `gi`), plus `tar` and this computer's own Node 22+, Bun
and pnpm 10, which stand in for the downloads. The output folder gets
`result.json` (each check, what it saw, the setup's timeline and every download
served), `perry.log`, `app.log` and screenshots. The exit code is 0 only when
every check passed. A run takes several minutes, most of it building the
dashboard.

## The computer

- **A throwaway home.** The room from `../desktop-app/room.ts`: its own `HOME`,
  XDG folders, display, session bus and notification daemon. Perry's folder is
  `$HOME/.perry` inside it. The owner's own is never read or written.
- **Nothing on PATH.** A folder of links to everything in `/usr/bin` and `/bin`
  except Node, npm, pnpm, Bun, git, Yarn, Deno, Homebrew and every engine's CLI.
  `cleanMachine` checks none of them can be found.
- **The app, as installed.** `pet/` copied into a folder of its own, nowhere near
  a Perry checkout, so it finds Perry only the way an installed app does.
- **No network for anything big.** A local server stands in for nodejs.org,
  npm's registry (Bun, pnpm, and Grok Build's package) and GitHub's archive of
  Perry's source, through `PERRY_SETUP_MANIFEST` (other addresses and checksums
  for `pet/desktop/runtime.js`) and `PERRY_NPM_REGISTRY`. The files are this
  computer's own Node, Bun and pnpm, packed as each upstream packs them, and
  this checkout's files as they are now. pnpm takes Perry's packages from this
  computer's store (`store-dir` in the room's `.npmrc`).
- **systemd.** The room has no user manager to talk to, so `shims.py` answers
  as `systemctl --user` and `journalctl --user` would for Perry's unit: it runs
  the unit's `ExecStart` with only the unit's environment, in a session of its
  own.
- **Grok Build** is `../engine-acp/fake-agent.ts`, packed as an npm package whose
  `grok` runs it with the Bun Perry downloaded. Its sign-in prints a device code
  and finishes after two seconds.

## The flow, each a check

1. `firstScreenOffersSetup`: the first screen offers "Set up Perry on this
   computer" beside pairing with a Perry elsewhere. (Fails before this change:
   the app only offered to pair. `PERRY_E2E_PET=<a checkout of main>/pet` runs
   the check against that app instead.)
2. `badChecksumRefused`: the first run is given Bun with the wrong checksum.
   Node.js installs, Bun is refused with words that say so and a Try again
   button, and nothing of Bun is left in Perry's folder.
3. `setupFinished`, `toolsInPerrysFolder`, `perryRunsInTheBackground`: with the
   right checksum, Try again goes on from Bun: Node.js, Bun and pnpm in
   `~/.perry/runtime`, Perry's source in `~/.perry/app`, his packages, the
   dashboard built, Perry started as a user service whose command and PATH are
   Perry's own tools, and the `perry` launcher written.
4. `dashboardOpensOnItsFirstPage`: the app finds Perry by itself and opens the
   dashboard, signed in, on "Start with something useful".
5. `engineInstalledInPerrysFolder`, `signedInFromTheApp`: Grok Build, chosen
   there, isn't installed; its Install button puts it in
   `~/.perry/engines/grok`; Sign in with Grok shows the device code and finishes.
6. `firstChatAnswered`: Start chatting, a message, the fake agent's reply.
7. `noTerminalOnTheWay`: no screen on the way mentioned a terminal or a command.

Everything it made goes with the room when it ends, Perry's service stopped
first.
