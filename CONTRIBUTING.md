# Contributing to Perry

Thanks for helping. Open an [issue](https://github.com/TheM1N9/perry/issues)
before starting on anything large, so the approach can be agreed first. Every
change goes in through a pull request against `qa`. When `qa` passes CI, it is
merged into `main` in one pull request; `main` is what ships.

## Running from source

You need Node.js 22.16 or newer (not 23), [pnpm](https://pnpm.io), [Bun](https://bun.sh)
and one engine's CLI signed in: [Codex](https://github.com/openai/codex),
[Claude Code](https://code.claude.com) or Grok Build. `perry setup` asks which
one Perry uses by default (`--engine <name>` answers without asking). Use
pnpm, not npm.

```bash
git clone https://github.com/TheM1N9/perry.git
cd perry
pnpm install
pnpm perry setup    # writes .env.local, asks for the default engine, connects this computer, starts Perry
```

For working on the dashboard with hot reload, stop the background service
(`pnpm perry stop`) and run the two halves yourself:

```bash
pnpm dev            # dashboard and backend on http://localhost:7377
pnpm runner         # the runner, in another terminal
```

`pnpm chat` talks to Perry from the terminal, which is handy for trying a
change without the dashboard.

## How it fits together

```
Telegram / WhatsApp ─┐
                     ├─> Perry's server: dashboard + backend ─> runner ─> the engine (Codex, Claude Code, ...)
Web chat ────────────┘    SQLite in ~/.perry
```

| Folder | What is there |
|---|---|
| `app/`, `components/` | The dashboard (Next.js) |
| `convex/` | Backend functions: chats, memory, jobs, approvals, Perry's MCP tools |
| `server/` | The local runtime those functions run on, over SQLite |
| `runner/` | The process that drives the engines on your machine (Bun) |
| `scripts/` | The `perry` CLI: setup, service, update, doctor |
| `pet/` | The desktop companion (Electron) |
| `site/` | The public landing page, a separate Next.js app |
| `evals/` | Behaviour checks against a live Perry |

The functions in `convex/` are written in Convex's style but run locally; no
Convex deployment is involved.

## Checks

CI runs these on macOS, Linux and Windows; run them before opening a PR:

```bash
bun scripts/lint.ts
pnpm exec tsc --noEmit -p convex
pnpm typecheck
bun scripts/smoke.ts
```

`scripts/lint.ts` fails on an empty `catch {}` with no comment inside saying why
ignoring the error is safe, on `any` or `@ts-ignore` in the files it lists, and
on more `any`s elsewhere than its baseline.

After `pnpm build`, `bun scripts/smoke.ts --memory` also starts Perry's
server on a fresh home and fails when it holds more than 300 MB at idle
(`--memory-limit=<MB>` for another limit). CI leaves it out, since it needs
the build. `perry doctor` shows what each of Perry's processes holds.

### Evals

Evals drive fresh web chats on a live Perry and assert on the replies and on
which tools ran. Each one cleans up its chats and memories when it ends, and
none of them message Telegram.

```bash
pnpm evals                  # all of them
pnpm evals --tag memory     # those tagged memory
pnpm evals search-chats     # one, by file name
```

They need a runner started with `--auto`, since nobody is there to approve.
To keep them off your own runner, start a short-lived one:

```bash
TOKEN=$(pnpm run -s connect -- --token-only --name evals | awk '/token/ {print $2}')
mkdir -p /tmp/perry-evals-work
PERRY_HOME=/tmp/perry-evals bun runner/index.ts --url http://127.0.0.1:7377 --token "$TOKEN" --dir /tmp/perry-evals-work --name evals --auto &
pnpm evals --runner-token "$TOKEN"
kill %1   # then revoke "evals" in the dashboard's Settings → Devices
```

Results land in `artifacts/evals/<time>/`.

## Landing page

```bash
cd site
pnpm install
pnpm dev
```

## Verification evidence

`artifacts/` holds CI replays, their fixtures, and a few on-demand checks. See `scripts/ci-replays.ts` and `.github/workflows/` for the CI commands. Write new screenshots, recordings and large result bundles to a disposable output directory or CI storage. CI uploads expire after 14 days.

The product typecheck excludes historical harnesses. CI checks those separately with `pnpm exec tsc --noEmit -p artifacts`.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
