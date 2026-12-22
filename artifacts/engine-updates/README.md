# Engine updates from Settings, across install layouts

Settings → Engines updates an engine's CLI on the computer it is on (`convex/engineUpdates.ts`, `runner/versions.ts`). Its command depends on how the CLI was installed, and that is where updates have broken. For example, an engine `perry setup` put in `~/.perry/npm` was updated into npm's own prefix and failed with EACCES every time (#772).

This replay checks each layout against a registry of its own. Two releases of a stand-in `@openai/codex`, a script that says its version, are served on loopback. Nothing is downloaded and no real CLI is needed. It starts a disposable Perry from the production build: a server on a spare port with its own `PERRY_HOME`. Each layout gets a fresh runner whose PATH finds only that layout's CLI. An update is asked for as Settings does (`engineUpdates:request`), and its outcome is read as Settings does (`engines:list`).

| Layout | Expected |
|---|---|
| npm's global layout in a prefix that isn't npm's own (`perry setup`'s `~/.perry/npm`) | `npm install -g --prefix "<that prefix>" …`, updated to 1.1.0 |
| Perry's own folder, `PERRY_HOME/engines/codex` | Perry's install command into that folder, updated to 1.1.0 |
| a prefix whose `bin` this user can't write | the administrator step (`sudo "<npm>" install -g --prefix …`), nothing run, still 1.0.0 |

```sh
pnpm build
bun artifacts/engine-updates/run.ts <outDir>
```

It needs Bun, Node and npm, plus `tar` to pack the stand-in. It writes `result.json` with each layout's command and outcome. The admin-only layout is skipped when the replay runs as root.
