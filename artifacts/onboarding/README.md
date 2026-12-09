# First run on a computer with nothing on it

An on-demand check that someone who has never touched a terminal can install
the Perry desktop app and get to a first answered chat with buttons alone.

```bash
pnpm install && pnpm --dir pet install
bun artifacts/onboarding/run.ts /tmp/perry-onboarding <release-dir>   # PERRY_E2E_XVFB=/path/to/Xvfb if it is not on PATH
```

`<release-dir>` is the perry command's release for Linux, a folder named
`perry` with its own `node/` and `bin/perry`: `perry-linux-x64.tar.gz` from a
nightly, unpacked, or `bun scripts/build-artifact.ts` followed by
`bun scripts/pack-cli.ts`. It is what the app downloads.

Linux only, like `../desktop-app` (it needs what that README lists: `Xvfb`,
`dbus-daemon`, Python's `gi`), plus `tar`. The output folder gets
`result.json` (each check, what it saw, the setup's timeline and every download
served), `perry.log`, `app.log` and screenshots. The exit code is 0 only when
every check passed.

## The computer

- **A throwaway home.** The room from `../desktop-app/room.ts`: its own `HOME`,
  XDG folders, display, session bus and notification daemon. Perry's folder is
  `$HOME/.perry` inside it. The owner's own is never read or written.
- **Nothing on PATH.** A folder of links to everything in `/usr/bin` and `/bin`
  except Node, npm, pnpm, Bun, git, Yarn, Deno, Homebrew and every engine's CLI.
  `cleanMachine` checks none of them can be found.
- **The app, as installed.** `pet/` copied into a folder of its own, nowhere near
  a Perry checkout, so it finds Perry only the way an installed app does.
- **No network for anything big.** A local server stands in for GitHub's
  releases (`PERRY_RELEASES`: the nightly's `release.json`, `SHA256SUMS` and
  `perry-linux-x64.tar.gz`, packed from `<release-dir>`) and for npm's registry
  (Grok Build's package, `PERRY_NPM_REGISTRY`). Perry listens on a port of the
  test's own (`PERRY_PORT`), never 7377.
- **systemd.** The room has no user manager to talk to, so `shims.py` answers
  as `systemctl --user` and `journalctl --user` would for Perry's unit: it runs
  the unit's `ExecStart` with only the unit's environment, in a session of its
  own.
- **Grok Build** is `../engine-acp/fake-agent.ts`, packed as an npm package whose
  `grok` runs it with the test's own Bun, by its full path. Perry installs it
  with the npm beside the Node his release carries. Its sign-in prints a device
  code and finishes after two seconds.

## The flow, each a check

1. `firstScreenOffersSetup`: the first screen offers "Set up Perry on this
   computer" beside pairing with a Perry elsewhere. (Fails before this change:
   the app only offered to pair. `PERRY_E2E_PET=<a checkout of main>/pet` runs
   the check against that app instead.)
2. `badChecksumRefused`: the first run is served a `SHA256SUMS` that doesn't
   match the archive. Download Perry fails with words that say so ("Perry's
   download didn't check out", the checksum in its details) and a Try again button, and
   nothing is left: no `~/.perry/runtime/versions/<version>`, no
   `runtime/.update-*`, no `runtime/current`.
3. `setupFinished`, `releaseInPerrysFolder`, `perryRunsInTheBackground`: with
   the right checksum, Try again downloads it again and goes on: the release in
   `~/.perry/runtime/versions/<version>`, `runtime/current` pointing at it, no
   Node.js, Bun or pnpm of the old setup in `~/.perry/runtime` and no
   `~/.perry/app`, Perry started as a user service on the release's own Node
   (`runtime/current/node/bin/node`), and the `perry` launcher handing over to
   the release's.
4. `dashboardOpensOnItsFirstPage`: the app finds Perry by itself and opens the
   dashboard, signed in, on "Start with something useful".
5. `engineInstalledInPerrysFolder`, `signedInFromTheApp`: Grok Build, chosen
   there, isn't installed; its Install button puts it in
   `~/.perry/engines/grok`; Sign in with Grok shows the device code and finishes.
6. `firstChatAnswered`: Start chatting, a message, the fake agent's reply.
7. `noTerminalOnTheWay`: no screen on the way mentioned a terminal or a command.

Everything it made goes with the room when it ends, Perry's service stopped
first.
