# Perry under the real service manager

Every other check stands in for launchd and systemd. This one doesn't: a source
checkout of Perry, built, is started, killed, stopped, quit and updated under
the service manager of a GitHub runner, with the service file `perry start`
writes there. It runs in CI (`real service` in `.github/workflows/ci.yml`) and
nowhere else.

```bash
bun artifacts/real-service/run.ts <output-dir>
```

**It never runs on a person's computer.** The service has one name per user
(`com.perry.runner`, `perry-runner.service`, the "Perry runner" task), whatever
`PERRY_HOME` says, so it would replace the owner's own Perry. It refuses unless
`GITHUB_ACTIONS` is `true`, the runner is GitHub's own, and there is no Perry
service yet, loaded or on disk.

The checkout follows a git remote in a folder beside it, with three commits:

| Commit | What it is |
| --- | --- |
| A | the commit before this one (`HEAD^1`: a pull request's base) |
| B | this one |
| C | B, with a page that doesn't build |

The steps, in order, on macOS and Linux:

1. `perry start` on A: the service is written and started, and Perry is ready.
2. The night: the owner's clock says 4, and nothing else asks. Perry finds B by
   himself, and is up on it. `perry run` is still A's, as after a real night.
3. C is there, and the owner asks for it: the build fails, and Perry is up on B.
4. `perry stop --quit`, B's command on A's `perry run`. Then the service is
   started directly, as a login does.
5. Give the old Quit marker the PID of a different live Perry helper, then
   run `perry start`. The service must come up and leave the helper alone.
6. `perry run` is killed (SIGKILL).
7. `perry stop`, then `perry start`.
8. `perry stop --quit`, and `perry start` before it has finished.
9. `perry run` hangs (SIGSTOP), and `perry stop --quit` has to force it.

On Linux systemd wakes a stopped process to end it, so there step 9 is one more
Quit, watched for longer; on macOS it is forced.

Windows is there for Quit, on B alone: 1, 4 and 5, then `perry stop`, then a
`perry run` of no task's that is killed, and a Quit that ends what it left.

## Failure inventory

Written before the check. What could go wrong, and what catches it:

- **It touches someone's Perry.** The guard above, before anything is written;
  a throwaway `PERRY_HOME` and a port that isn't 7377 besides.
- **There is no real service manager to ask.** On macOS `launchctl print
  gui/<uid>` must answer, on Linux `systemctl --user` must. If not, the check
  fails with what it was told. It never goes on with a stand-in.
- **Perry is up, but not as the service.** After each start, the process the
  manager names must be the one in `perry.pid`.
- **"Ready" is only a page answering.** Ready is the dashboard's health and the
  runner's own check-in, and `perry run` saying `ready`.
- **The night's update never starts, or someone else's did.** The result must
  say `nightly`, from A to B. Only the minute's tick asks for it.
- **The update says it went, but Perry runs the old one.** The checkout is at B,
  with a build that isn't A's, and the dashboard that answers started after it.
- **The service's environment can't update.** A service has a bare PATH: git,
  pnpm and Node are found only by what `perry start` wrote. The update runs
  under the real one.
- **The service manager takes the pause for an update as a crash.** `perry run`
  must be the same process before and after both updates.
- **A commit that doesn't build leaves Perry down, or on it.** The result says it
  failed and that he went back, the checkout is at B, the build is the one he
  ran, and he is ready.
- **An old Quit blocks a new start.** The OS can give the PID to another Perry
  process. A helper with its own `--quit` flag must neither delay the next start
  until it fails nor be killed. A genuine `perry stop --quit` must still finish
  before its replacement starts. The helper has a deadline and exits on cleanup.
- **Quit leaves something running.** Every process his files name, and all they
  started, is noted before by PID and birth, and none is there after. Nor is
  any process that names the checkout.
- **Quit, he comes back.** launchd and systemd wait 30 seconds before a restart,
  so he is watched for longer: no `perry run`, no dashboard.
- **He stays off only because nothing tried to start him.** After the direct
  start, the manager must say that it ran `perry run` again and that it ended
  with 0.
- **A forced Quit looks like a crash to the manager, which starts him again.**
  Step 9, watched for over a minute.
- **A crash isn't noticed, or what it left is in the way.** After the SIGKILL the
  manager starts a new `perry run` by itself, what the old one had started is
  gone, and the new one is ready.
- **`perry start` right after a stop finds the old one, and does nothing.** It
  must end ready, with a new process. So too right after a Quit, where the
  Quit still running must not end the new one: he is watched a while after.
- **A step passes on what an earlier one left.** Each compares with the process
  it noted just before.
- **The check ends something that isn't Perry's.** A missing PID file reads as 0,
  which the system's first process has as its parent: 0 is never his.
- **The check hangs.** Every wait has an end, every command a limit, and the job
  its own.
- **A failure can't be understood from CI.** `result.json` has every step with how
  long it took, and beside it are the service's log, its file, what the
  manager says of it, and Perry's own files. No keys: the settings aren't kept.
- **Something is left for a later step of the job.** The service is removed at the
  end, whatever happened.

Not covered: a release (the desktop app's Perry) updating under the real
manager, which `../release-update` does with a stand-in; a real login or
reboot; the desktop app itself.
