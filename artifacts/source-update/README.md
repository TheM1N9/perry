# Updating Perry from a checkout

## Failure inventory (#842)

- A Git pull changes desktop exports. The old CLI or a long-lived supervisor
  reuses the old module with a new importer. A fresh checkout alone would
  miss this. Exercise an upgrade from an older revision and another where
  the fixed updater itself crosses an export change.
- The update fetches twice, installs or builds twice, loses the original
  revision, always reloads, or restarts a pet whose files did not change.
  A no-op update must terminate without starting another update.
- Refresh starts or installs a missing pet, reports success when its
  dependencies or executable are missing, leaks a child, or claims a
  dashboard build failed when only the pet failed. Retrying the pet
  alone must not touch a healthy dashboard.
- The command can start but exit unsuccessfully before accepting a
  reload or restart. Verify failure on both update and pet-only retry,
  and distinguish the short command from the replacement app, which
  can run for days. A stuck hand-off must have a deadline.
- A failed pull, dependency install or build proceeds to refresh. A
  successful update changes settings, loses a note, launches a second
  service, starts a stopped service or clears a deliberate Quit.
- The service reports ready with the old build or an old runner heartbeat.
  Check the build ID, process identity and a check-in after restart.
- The replay touches the operator's home, real service manager, login
  items, network remotes, engines or installed desktop. Use a local Git
  remote, disposable data and bounded child lifetimes. Verify cleanup
  on success and failure. Keep packaged release tests separate.

## Fast replay

Run from an installed source checkout on Linux or macOS.

```sh
pnpm exec node artifacts/source-update/run.mjs
```

Pass an output directory as the first argument or read
`node_modules/.cache/source-update/result.json`. It reports the command
status, the ordered steps and cleanup. CI runs it on Linux when checkout
or pet code changes. The macOS run also covers a refused app hand-off.

The replay copies tracked source files into a temporary Git remote and a
second checkout, both under paths containing spaces. It exercises the
previous updater's in-process import across a real pull, then runs the
normal CLI across a second export change. Each update starts with a Quit
marker. The package manager, dashboard build, OS service manager and
Electron are stand-ins that record which steps actually run. Failed
pulls, installs, builds and desktop launches are exercised separately.
The desktop command runner checks that a failed build remains an error
and a pet-only failure leaves the successful dashboard update intact.
The packaged release replay in `artifacts/release-update` is independent.

## Rehearsal with a running service

Use a disposable machine with no existing Perry service or login item.
Use only a local Git remote, a fresh home, a free loopback port and a
throwaway dashboard key. The hosted-runner test in
`artifacts/real-service` covers service restarts, overnight updates and
rollback under a native service manager.

1. Start with the tree at `63809077` on the local remote. Clone it, run
   `pnpm install --frozen-lockfile` and `pnpm build`, and start Perry
   with `perry start --keep-pet`. Use an installed checkout pet or the
   command recorder from the fast replay. Save a note in Brain.
2. Advance the local remote to `bf50f083` and run `perry update` from the
   old checkout. The dashboard restarts but the CLI reports a missing
   `completeRelease` export. Repeat from a clean copy of the same initial
   build with the fix included in the target tree.
3. Check one root install, one production build, a new supervisor, one
   runner check-in after the update began and a single pet restart
   request. Compare `updates:status.uiVersion` with `.next/BUILD_ID` and
   reopen the same note. Check the settings file is unchanged.
4. Change a desktop export again with the fixed CLI already installed.
   Run the CLI and dashboard update paths separately. A dashboard update
   keeps its supervisor. Repeat with unchanged pet files, then with a
   failing pet install. Run `perry pet refresh` after correcting the
   failure and verify the dashboard PID and build ID stay the same.
5. Stop Perry, remove only the fixture pet, and run the update again.
   Verify it stays stopped and no pet is installed. Start it explicitly,
   check the note and settings, stop it and dispose of the test home.
