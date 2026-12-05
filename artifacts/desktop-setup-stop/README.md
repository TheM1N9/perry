# Desktop setup never starts a release beside a running Perry

When the desktop app sets up the Perry it carries over an earlier release
(`pet/desktop/setup.js`, the `perry` step), it stops the Perry running before
and switches `runtime/current` only once that Perry is gone: no supervisor
holding `perry.pid` (or the Windows task's `service/runner.pid`), no service
the service manager calls running (`perry running`, asked of the new release),
and nothing answering at his address three looks in a row.

`run.mjs` runs that step against a real release, the one an app carries (or a
`perry` command's release), in a throwaway home, on a port of its own:

```bash
node artifacts/desktop-setup-stop/run.mjs <release-dir> <output-dir>
```

It writes `result.json` to the output directory and exits non-zero if a check
fails. `pet/installer/smoke.mjs` runs it on each packaged app's own Perry in CI
(`.github/workflows/desktop.yml`), which keeps each system's `result.json` as
the `desktop-setup-stop-<system>` workflow artifact.

1. The release before is one whose stop fails (its `perry` exits 1), a
   supervisor stand-in is alive and named in `perry.pid`, and the address takes
   connections but never answers. Setup must fail at the `perry` step with the
   "didn't stop" message, saying the supervisor still runs, and leave `current`
   on the release before.
2. The supervisor ends (its `perry.pid` left behind, stale) and the address
   closes. Try again must finish the `perry` step and point `current` at the
   carried release.

The service manager is a stand-in that knows no Perry (`systemctl` and
`launchctl` first on `PATH`, failing), so this computer's own Perry service
is never asked or touched. Windows asks its real Task Scheduler, read only.

## Failure inventory

- A stop that fails, with the health check timing out, counts as stopped, and
  the new release starts beside the old one (the bug this guards).
- One failed look at the address counts as stopped while the server is busy.
- `perry running` is missing, crashes or prints something else, and that reads
  as "nothing running".
- A `perry.pid` left by a crash, naming no process (or one that took the number
  since), blocks setup forever.
- On Windows, the release before runs on another Node, and a check filtered by
  program path never sees its supervisor.
- A unit still stopping (`deactivating`) reads as stopped.
- `current` moves before the old Perry is gone, or after setup failed.
- Cancelling as one step ends lets the next one start anyway (a `perry setup`
  left running).
- The test reaches the owner's `~/.perry`, port 7377, or their service.
