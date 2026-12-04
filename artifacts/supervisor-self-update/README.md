# Updating Perry updates `perry run` too

"Update Perry" must leave every Perry process on the new code, the supervisor
(`perry run`, which runs the dashboard and the runner and does the updates)
included. This check updates a throwaway Perry, cloned from a throwaway git
remote and run by the real supervisor, through the dashboard's own update flow
(Settings → General → Updates: check, download, install).

```bash
pnpm install --dir pet --frozen-lockfile        # for the desktop app's part (Linux)
bun artifacts/supervisor-self-update/run.ts /tmp/perry-supervisor-update   # PERRY_E2E_XVFB=/path/to/Xvfb if it is not on PATH
```

Commit first: the check updates to this checkout's `HEAD`, from the commit where
it leaves `origin/main` (`PERRY_E2E_OLD` names another). It builds the dashboard
three times (the old commit, `HEAD`, and `HEAD` with `perry run` changed), so run
it where there is memory for `next build`. The throwaway remote and checkout go in
`~/.cache` (`PERRY_E2E_WORLD` moves them), on the disk pnpm's store is on, and
are removed when it ends. The output folder gets `result.json`
(each check, what it saw, the supervisor's log lines), `update-result.json` and
screenshots of "Restart Perry to finish updating" on Settings → Devices and
Settings → General. The exit code is 0 only when every check passed.

On Linux with `pet/node_modules` the real desktop app (`pet/ --desktop`, on a
display of its own, `../desktop-app/room.ts`) presses the page's Restart Perry
and runs its own restart; it writes a throwaway `.env.local` in this checkout
while it runs, and refuses to start where one exists. Elsewhere (macOS, or
`PERRY_E2E_DESKTOP=0`) the check does what the app does with the request. Headless Chrome
looks at the pages (`PERRY_E2E_BROWSER` names it); `PERRY_E2E_BROWSER=none` skips
that, leaving the API's word for the page's state.

## What stands in for what

- **The remote.** A bare repo in a temp folder, which the checkout follows.
  The check pushes the commits to it that Perry then finds as updates.
- **The service.** `$PERRY_HOME/bin/perry start` starts `bun scripts/perry.ts
  run` in the background, as launchd, systemd or the Windows launcher does, and
  `stop` sends it SIGTERM, as `perry stop` does.
- **The engine.** The fake Grok agent (`../engine-acp/fake-agent.ts`) answers chats.

## How it could fail

Written before the check; each is asserted in `run.ts`.

A supervisor from before this change (`origin/main`), updated to it
1. The update fails, or never says how it went.
2. The old supervisor is somehow replaced, or stops, though it has no code to do it with.
3. The new dashboard takes the old supervisor for an up-to-date one: no "Restart Perry to finish updating" on
   Settings → Devices or Settings → General → Updates.
4. Let other devices reach Perry writes a restart request the old supervisor can't pick up, and waits for it to
   time out, instead of saying up front that Perry needs a restart; or doesn't write `.env.local`.
5. Restart Perry, from the page, does nothing: the desktop app doesn't pick the request up, or restarts only part
   of Perry; or the supervisor that comes back is still behind.

An up-to-date supervisor, updated to a commit that changes `scripts/perry.ts`
6. The update runs while a reply is in flight and cuts it off ("Perry restarted during this reply").
7. The supervisor keeps its old code: no line from the new code in its log, or the code it reports differs from
   the checkout's.
8. The new supervisor gets a new PID (launchd and systemd would lose it), or doesn't hold `perry.pid`, or the
   status file isn't its own.
9. The runner or the dashboard doesn't come back, or comes back on the old code, or twice.
10. A chat doesn't work afterwards.

Let other devices reach Perry, on an up-to-date install
11. Turned on, the dashboard doesn't listen on the network (`0.0.0.0`), or Settings says it does before it does;
    turned off, it still answers on the network.
12. The switch restarts the supervisor or the runner, rather than the dashboard alone.
    (Found by this check: after a full restart with PERRY_HOST in `.env.local`, which Bun loads into the
    supervisor's environment, the switch was refused as "set in the environment that starts Perry".)
13. Stopped, Perry leaves its lock or a status that isn't "stopped".

Not checked here: launchd, systemd and the Windows launcher themselves (the
supervisor keeps its PID through the update on macOS and Linux, which is what
they go by; Windows' hand-over to a child in the same job is by reading),
an update that fails halfway (the old supervisor is only replaced after a
successful one, and only by a version that starts: `perry.ts help` runs first),
and a real network beyond this computer's own address.
