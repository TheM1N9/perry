# A release of Perry updates to a newer one

A Perry installed from a release (the desktop app's, or the perry command's)
updates from his channel's newest release (`pet/desktop/version.js`): its
`release.json` names it, and this computer's perry command archive, checked
against `SHA256SUMS`, becomes `~/.perry/runtime/versions/<version>`. The home is first set up the way an app
that carries no Perry sets him up (`perry pet`, from a checkout): it downloads
the channel's newest release the same way (`pet/desktop/setup.js`). Then three
things move Perry onto a newer one, and all three are run here, one after
another, on that home:

1. `perry update` in a terminal (`scripts/perry.ts`, `updateRelease`).
2. The dashboard's Update (Settings → General → Updates): `perry run` gets the
   release while Perry keeps running, then hands the switch to a
   `perry update --finish` outside the service (`releaseSelfUpdate`).
3. The desktop app, updated itself, carrying a newer Perry than the one in use
   (`pet/desktop/release.js`, `carriedNewer`; `setup.js` moves him onto it).

```bash
node artifacts/release-update/run.mjs <release-dir> <output-dir>
```

`<release-dir>` is a release folder named `perry` (the one an app carries, or a
perry command release). The older and newer releases are hard-linked copies of
it with only the version in `perry-artifact.json` changed. They are served
from `127.0.0.1` on a port of the test's own, as `PERRY_RELEASES` names it.
Perry runs in a throwaway home with an explicit `PERRY_PORT` (never 7377), and
systemd's user manager is stood in for by `../onboarding/shims.py` (Linux
only). `pet/installer/smoke.mjs` runs it on the Linux app's Perry in CI and
keeps `result.json` as the `release-update-linux` workflow artifact.

## Failure inventory

What could go wrong, and the check that catches it:

- **The owner's Perry is touched.** The test refuses to run if the home is the
  real `~/.perry`, if either port is 7377, or if the service it writes would
  run the real `systemctl` (the shims must come first on the unit's PATH).
  `INVOCATION_ID` is removed, so nothing reaches for `systemd-run`.
- **The app's setup installs a download that doesn't match its checksum.** The
  first setup is served a corrupt archive: it must stop on Download Perry with
  "Perry's download didn't check out" (the checksum in its details) and Try again, leaving
  no release in `versions/`, no `runtime/current` and no `runtime/.update-*`.
  Tried again with the right one, it must finish, Perry running from the
  release it downloaded.
- **A download that doesn't match its checksum is installed.** A corrupt
  archive is served first. `perry update` must fail and say so, with the
  release in use, the service and `versions/` left as they were, and no
  `runtime/.update-*` left behind.
- **An older release is installed.** With an older version served,
  `perry update` says Perry is the latest and changes nothing.
- **Perry isn't stopped before the switch, or doesn't start after it.** After
  each update, `perry run`'s own program (from `/proc/<pid>/exe`) must be the
  new release's Node, and the dashboard must answer on the test's port.
- **`current` points at the wrong release, or releases are lost.** After each
  update, `current` must name the new release, the one before it is kept, and
  older ones are gone.
- **The service isn't written for the new release.** The unit runs
  `runtime/current`, never a version's folder.
- **Settings or data are lost.** `settings.env` keeps every key with its value
  (the dashboard key, the port, `PERRY_RELEASES`), the dashboard key still
  works against the backend, and a file of the owner's in the home is
  untouched.
- **The dashboard's update goes nowhere.** The dashboard must find the update
  (`updates:check`), download it (`updates:download`) and install it
  (`updates:update`). The switch can't be cut off by the service stopping, and
  `updates:status` reports that it went: `last.ok`, `last.to` the new version.
- **The app moves Perry onto an older release, or not onto a newer one.**
  `carriedNewer` must be false for an older carried Perry. For a newer one,
  the app's setup must say it is moving Perry, finish, and leave him running
  on it on the same port with the same settings.
- **Something is left running.** The service is stopped at the end, whatever
  happened.

`result.json` lists each check, with the service log and `update.log` (the
dashboard update's switch) for one that failed.
