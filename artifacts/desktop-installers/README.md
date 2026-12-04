# Linux installers, end to end

`artifacts/desktop-installers/run.ts` launches the packaged AppImage, and the
program unpacked from the deb, against a fresh Perry on a spare port, on its
own virtual display. It needs a production build and the installers, on Linux
x64 with `Xvfb` (set `PERRY_E2E_XVFB` to its path if it is not on `PATH`):

```bash
pnpm install && pnpm build
pnpm install --dir pet/installer --frozen-lockfile && pnpm --dir pet/installer run dist
bun artifacts/desktop-installers/run.ts <output-directory>
```

It downloads Whisper Tiny (about 40 MB) into a temp folder. The app gets a temp
`HOME`, `PERRY_HOME` and models folder, no session D-Bus and no Wayland socket,
so it cannot reach the owner's screen, tray, `~/.perry` or running pet. It
writes `result.json` and `pet.png` to the output directory.

What each system's packaged app loads is also checked in CI, by
`pet/installer/smoke.mjs` (`.github/workflows/desktop.yml`).

## Failure inventory

- The deb has the wrong name, version or dependencies, no launcher entry or
  icons, still carries Electron's npm package, or installs a command called
  `perry` over Perry's CLI.
- The AppImage needs `libfuse2`, or stops at Chromium's sandbox where
  unprivileged user namespaces are restricted.
- The packaged app does not start: a file left out of the package, or the entry
  module loading `main.js` after Electron is ready, so the profile or switches
  are set too late.
- It runs, but does not know it is installed: not called Perry, not given
  `--desktop`, or keeping its profile outside `PERRY_HOME`.
- The pet page never loads, loads without the preload bridge (sandboxed preload
  from inside `app.asar`), or renders no platypus.
- ONNX Runtime or sharp cannot be loaded from `app.asar.unpacked` by the main
  process (talking to him).
- The meeting worker cannot be forked from inside `app.asar`, or cannot load the
  model there (meeting notes).
- Starting again (Restart, an update taking over) runs a program inside the
  AppImage's mount, which is gone once the old one quits.
- Asking it to quit leaves processes behind.
