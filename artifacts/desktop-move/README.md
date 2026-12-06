# The desktop app moves what its old setup left onto the Perry it carries

Before the desktop app carried Perry, its setup downloaded Node.js, Bun and pnpm
into `~/.perry/runtime`, Perry's source into `~/.perry/app` (his settings in its
`.env.local`), built him there, and installed a service and a `perry` launcher
that ran that checkout on Bun. An app that carries Perry finds that Perry still
in use (the launcher runs `~/.perry/app`) and moves him onto the release it
carries, on its own, with the setup checklist titled "Updating Perry"
(`pet/desktop/setup.js`, `oldSetupInUse`).

`run.mjs` runs that move with a real release (the one an app carries, or a
`perry` command's release), in a throwaway home, on a port of its own, on
Linux:

```bash
node artifacts/desktop-move/run.mjs <release-dir> <output-dir>
```

`pet/installer/smoke.mjs` runs it on the Linux app's own Perry in CI and keeps
`result.json` as the `desktop-move-linux` workflow artifact.

What it starts from:

- `~/.perry/app` with `scripts/perry.ts` and an `.env.local` holding a
  dashboard key, the port and `PERRY_HOST`.
- Node.js, Bun and pnpm in `~/.perry/runtime`, each marked whole, Bun being
  `old-bun.sh`: its `run` holds the service up, its `stop` stops the service.
- The launcher `~/.perry/bin/perry` naming `~/.perry/app` with `--cwd`.
- Perry's systemd unit running that checkout on that Bun, through
  `../onboarding/shims.py`, which stands in for `systemctl --user` (the
  computer's own is never asked).
- A file of the owner's in `~/.perry/files`.

What it checks, after the setup flow runs to its end:

- The setup says it is moving Perry, and the old one was asked to stop.
- His settings are the release's (`settings.env` is the old `.env.local`).
- The launcher and the unit run the release; nothing names `~/.perry/app` or
  Bun.
- Perry answers on the old port, and takes the old dashboard key.
- `~/.perry/app` and `~/.perry/runtime/{node,bun,pnpm}` are gone; the release
  and `runtime/current` are there; the owner's file is untouched.
- No move is due any more.

## Failure inventory

- The move never starts: the app keeps running the old checkout on Bun.
- It starts while the old Perry still runs, and two Perrys share one home.
- The old Perry's settings are lost: a new dashboard key (every paired phone
  and computer locked out), another port, Telegram gone.
- Settings the release had already (a `perry` command installed later) are
  overwritten without a copy, or win over the ones in use.
- `perry start` kickstarts the old unit, which still runs the checkout on Bun.
- The launcher still names the checkout, so the app moves him again each launch
  or finds the old settings.
- The old files go before the release runs, or a failure leaves neither.
- The owner's data in `~/.perry` (the database, files, engines) is touched.
- Someone's own checkout (one with `.git`) is taken for the old setup's.
- The test reaches the owner's `~/.perry`, port 7377 or their service.
