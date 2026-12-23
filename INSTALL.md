# Install Perry

Perry runs as a single-owner service on your computer. Chats, memory and files
are stored under `~/.perry`. You use your own engine account and connect only
the services you need. The chosen engine and those services receive the
content needed for your request; local storage does not mean offline processing.

Perry shares usage diagnostics with PostHog by default: pages opened, features
used, speed and error types, never messages, files or keys. Turn them off in
**Settings → Privacy** for each browser. The installer also sends an
install count; set `PERRY_TELEMETRY_DISABLED=1` before installing to stop it.

```bash
curl -fsSL https://raw.githubusercontent.com/TheM1N9/perry/main/install.sh | sh    # macOS, Linux, WSL
```

```bat
powershell -c "irm https://raw.githubusercontent.com/TheM1N9/perry/main/install.ps1 | iex"   # Windows: Command Prompt or PowerShell
```

The installer downloads Perry's prebuilt release for this computer (macOS on
Apple Silicon, Linux x64, Windows x64) from GitHub: the dashboard, its
server, the runner and the `perry` command, with a Node.js and npm of their own.
It checks the download against the release's `SHA256SUMS`, puts it in
`~/.perry/runtime/versions/<version>`, points `~/.perry/runtime/current` at it,
and puts the `perry` command in `~/.perry/bin`. Nothing is compiled, nothing
else is installed, and nothing needs sudo or an administrator. No engine:
`perry setup` asks which one Perry thinks with and installs that one. Then it
runs `perry setup`, which walks the steps below, connects this computer, starts
Perry in the background, and opens the dashboard already unlocked. To update,
`perry update` (or Settings → General → Updates on the dashboard, or the
installer again) installs the newest release on Perry's channel, keeps the one
before it, and starts Perry on the new one. The channel is the release's own:
nightly (`1.2.0-nightly.41`, built from `main`, the default) or stable
(`1.2.0`, from a tag; `PERRY_CHANNEL=stable` before the installer). Setting
`PERRY_CHANNEL` in `~/.perry/settings.env` changes which one he follows; he
never goes back to an older version. On Windows the installer runs in
a PowerShell of its own, so open a new terminal afterwards for the `perry`
command.

From source instead, for a checkout of Perry you can change: `sh -s -- --source`
on macOS and Linux, `Set-Item Env:PERRY_SOURCE 1` before the installer on
Windows. Then it adds what is missing: Git (Windows, through winget), Node.js
22.16 or newer, but not 23 (winget on Windows; on macOS and Linux, Node's own build in
`~/.perry/node`, checked against its published checksum), pnpm and Bun. It
clones Perry into `~/perry` (`PERRY_DIR` changes that), installs the packages,
and runs `perry setup`, which also builds the dashboard; `perry update` updates
it from then on. A checkout an earlier run made, `PERRY_DIR`, `PERRY_REPO` and
`PERRY_BRANCH` mean from source too.

Where nobody can answer questions (a server, CI, a script), name the default
engine, and setup goes on without asking; without one it stops rather than
pick for you:

```bash
curl -fsSL https://raw.githubusercontent.com/TheM1N9/perry/main/install.sh | sh -s -- --engine claude
```

```bat
powershell -c "Set-Item Env:PERRY_ENGINE claude; irm https://raw.githubusercontent.com/TheM1N9/perry/main/install.ps1 | iex"
```

`perry setup --engine <name>` and `PERRY_ENGINE` do the same in a clone. The
names are `codex`, `claude`, `grok`, `cursor`, `fx`, `kiro`, `muse`, `pi`,
`opencode`, `copilot`, `droid`, `kimi`, `devin`, `gemini` and `antigravity`. `PERRY_ENGINE` in the
environment Perry's server starts in also becomes the default of an install
with none chosen yet (one already chosen stays); the end-to-end checks in
`artifacts/` start their test Perrys this way.

In a clone of your own, the same without the installer:

```bash
pnpm install
pnpm perry setup
```

Perry runs on macOS, Linux and Windows:

| | macOS | Linux | Windows |
|---|---|---|---|
| Bun | `curl -fsSL https://bun.sh/install \| bash` | `curl -fsSL https://bun.sh/install \| bash` | `powershell -c "irm bun.sh/install.ps1 \| iex"` |
| Codex, if you choose it | `npm i -g @openai/codex` or `brew install --cask codex` | `npm i -g @openai/codex` or `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `npm i -g @openai/codex` |
| Claude Code, if you choose it | `curl -fsSL https://claude.ai/install.sh \| bash` | `curl -fsSL https://claude.ai/install.sh \| bash` | `irm https://claude.ai/install.ps1 \| iex` |
| Grok Build, if you choose it | `npm i -g @xai-official/grok` | `npm i -g @xai-official/grok` | `npm i -g @xai-official/grok` |
| Codex's sandbox | Seatbelt, built in | bubblewrap, shipped with Codex; needs user namespaces | a restricted token, set up by Codex |
| Background service | launchd agent | systemd user unit | Task Scheduler task at logon |

`perry doctor --machine` checks all of that on the machine it runs on.

Setup checks what is already configured and asks for what is missing. You can
run it again to finish an interrupted setup.

## Running it

`perry setup` leaves Perry running: the runner and the dashboard (a production
build on port 7377; `PERRY_PORT` changes it) under one background service that
starts at every login and restarts either one if it crashes. From then on:

| | |
|---|---|
| `perry status` | whether it is running, and where the dashboard is |
| `perry logs [--no-follow]` | follow runner and dashboard logs until Ctrl+C, or show recent lines once |
| `perry open` | start Perry if needed and open the unlocked dashboard |
| `perry stop` / `perry start` | stop it, or start it again |
| `perry remote [off]` | an https address for your phone and other computers, over Tailscale (see [Reaching Perry from elsewhere](#reaching-perry-from-elsewhere)) |
| `perry update` | a release: the newest on its channel, checked against its checksums, and Perry restarted on it (the release before kept). A checkout: pull, install dependencies, rebuild and restart |
| `perry doctor` | check this machine and your deployment |
| `perry pair` | a new code to claim Perry on Telegram |
| `perry run` | run it in this terminal instead, to watch it or to answer approvals there |
| `perry uninstall` | stop it starting at login, then pick: keep everything (`~/perry`, and `~/.perry` with all Perry knows), or remove both from this computer, which deletes your chats and memory for good (back up `~/.perry` first to keep them). `--keep-files` or `--remove-files` answers without asking |

The `perry` command is a small launcher in `~/.perry/bin`, added to your PATH,
that runs the CLI from your checkout whatever folder you are in. The engines
work in `~/.perry/workspace` unless you connected with another folder.

## What the wizard does

Web chat uses the engine you choose and follows that engine's sign-in
requirements. Telegram, WhatsApp and other integrations are optional.

1. **Telegram bot, optional.** To talk to Perry on Telegram as well as in the
   dashboard, message [@BotFather](https://t.me/BotFather), send `/newbot`,
   answer two questions, and paste the token back; the wizard checks it against
   Telegram before continuing. Press Enter to skip, and Perry is yours from the
   dashboard alone. Add a bot later in **Settings → Telegram**, then generate
   a pairing code there and send it to that bot. Without a bot, job results and page-watch
   alerts stay in the dashboard (a job's results in its own chat) rather than
   reaching you as messages.
2. **The default engine.** Perry thinks with a coding agent on your own
   subscription, and which one is yours to choose: Codex (ChatGPT), Claude
   Code (Claude), Grok Build (Grok) or Antigravity (Google, experimental). The
   wizard lists each with whether it is installed and signed in here, and asks
   which Perry should use by default; with exactly one ready, Enter picks it,
   and it still asks. It then offers to install the one you chose, if it is
   missing, and to sign in to it with its own sign-in (`codex login`, `claude
   auth login`, `grok login`; a device code where there is no browser).
   Antigravity is turned on later from Settings, where its Gemini API key is
   kept. Setup stops if the engine is missing and you'd rather install it
   yourself, or if it is too old for Perry. Run again, it keeps the engine
   already chosen; `--engine` changes it. Change it any time in Settings →
   Engines, where each engine can be signed in too, and pick another
   model, on any engine, for a single chat. An install from before this
   choice existed ran on Codex, and keeps Codex as its chosen default.
3. **Your phone and other computers.** The dashboard listens on this computer
   alone (127.0.0.1) unless you let other devices in. The wizard asks once,
   No being the default; Yes writes `PERRY_HOST=0.0.0.0` to `.env.local`, so
   a phone, another computer's runner or desktop pet, or a synced Perry can
   open it over your network or Tailscale, still with a key. `--lan` or
   `--no-lan` answers without asking. See [Dashboard](#dashboard).
4. **Saving it.** Generates a dashboard key and writes it, with the bot token,
   to a gitignored `.env.local`.

Then `perry setup` builds the dashboard and starts Perry in the background. Its
server makes the database, connects this computer's runner, and starts asking
Telegram for messages; nothing needs to be reachable from the internet. With a
bot, it prints six digits. Without one there is nothing to claim: the dashboard
key is the owner's key.

On the welcome screen, check that the chosen engine is ready and sign in if
needed. Choose **Start chatting** to write your first message. Voice and
personalization are optional. Later, `perry open` reopens the dashboard and
**Settings → Engines** shows sign-in and readiness on each computer.

Send those six digits to your bot. Whoever sends them first owns that install,
and from then on every other sender is ignored without a reply. Codes expire
after an hour.

Then:

```
/help
remember that I drink coffee black
what do you know about me
```

### Updating an install from before October 2026

Perry moves its data forward on its own as it starts, but two old moves are no
longer in it. An install that has not run them takes one stop on the way, on
commit `431d433`, the last Perry that has them:

- **Last started before 3 October 2026** (before commit `46f3c4f`): memories
  from before Brain's pages, people's pages and projects' journal days move into
  Brain when `431d433` starts. Perry still loads and recalls memories that never
  moved, but Brain only shows them once they have.
- **Coming from a Convex install** (before 26 September 2026, with a
  `CONVEX_DEPLOYMENT` in `.env.local`): `perry migrate` on `431d433` exports the
  deployment (chats, messages, memory, USER.md, tasks, jobs and files) and
  imports it into `~/.perry`, keeping every id. The deployment is only read;
  delete it at dashboard.convex.dev when you are happy.

In Perry's folder:

```bash
perry stop
git fetch origin && git checkout 431d433
pnpm install --frozen-lockfile && pnpm build
perry start          # makes the moves; `perry logs` says what moved and where the backups are
perry migrate        # only for an install still on Convex
git checkout main && perry update
```

## Changing keys later

Enter each service key beside the feature that uses it: the bot token in
**Settings → Telegram**, the Gemini API key in **Settings → Engines**, and the
Composio key in **Settings › Connected apps**. Changes apply on the next turn; a new bot
token takes effect within a few seconds.

Service keys entered there are write-only. The control shows whether one is set, where it
came from, and its last four characters, and never reads one back. A key saved
there overrides the one in `.env.local`, and clearing it falls back to that one
if it exists.

`DASHBOARD_KEY` stays in `.env.local` on purpose. It is what guards that page,
so it is never typed in or shown there. Settings → Dashboard key → **Rotate key**
writes a new random one to `.env.local` and signs out every other browser;
`perry open` then opens the dashboard with it. A lockout stays recoverable:
change it in `.env.local`, in Perry's folder, then run `perry stop` followed by
`perry start`.

## Connecting your machine

Perry thinks and works through the engine you chose, on your machine. The
computer Perry is installed on is connected by its server as it starts;
nothing to do. Open Settings → Engines in the dashboard to see each
engine's account, sign in, or change the default engine; the runner reports
which models each subscription offers. Perry answers while the
computer is on: a message sent while the runner is not running fails with a
clear error, and one sent on Telegram while the computer is off is answered when
it wakes.

Another machine can do the work too. Perry's server must let other computers
in (`PERRY_HOST=0.0.0.0`, see [Dashboard](#dashboard)). On Perry's computer, then
on the other one (which reaches Perry's server over your network, say by its
Tailscale address):

```bash
pnpm run connect -- --token-only                                   # prints an address and a token
pnpm run connect -- --url <address> --token <token> --dir <folder> --service
```

What Codex wants to do beyond its sandbox is asked in the runner's terminal, in
the dashboard and, if you own Perry from Telegram, as a Telegram message with
Approve, Decline and Always allow buttons. Turn Telegram prompts off in Settings
→ Approval rules. After 12 approvals of the same eligible action in the same
place with no declines, Perry offers to remember it. Choose **No, keep asking**
to dismiss the offer. Settings → Approval rules lists both learned and manual
rules and lets you revoke either.

Each machine has a policy, set when starting it:

```bash
pnpm run runner -- --policy review   # ask | review | trust; --auto means trust
```

With `review`, a quick turn on your subscription looks at each request first
and runs the routine ones; the rest are asked. It runs on the chat's own
engine, or on your default engine when that one can't take quick turns (Grok
Build can't), else on any engine signed in here that can. On Codex,
`PERRY_REVIEW_MODEL` picks its model (by default the first model Codex lists
as fast).

New web chats are named the same way, by the same engine: the first message
titles the chat at once, and a quick turn replaces it with a short name (on
Codex, `gpt-6-luna` or the first Luna it lists; `PERRY_TITLE_MODEL` picks
another model).

Codex is told which OS and shell it is on (PowerShell on Windows, your login
shell such as zsh or bash elsewhere), so its commands, paths and "open this"
requests fit the machine.

### Perry on two computers, kept in sync

The way above has one Perry, which other machines work for. To have Perry itself on
two or more computers, each with all of your chats, memory, notes, to-dos and
files and each working on its own, install Perry on each and pair them in
**Settings → Devices → Sync**: show a code on the computer whose Perry you keep,
and join with it on the other. The joining computer takes that computer's data
(its own is backed up to `~/.perry/sync-backups` first). Changes then go both ways
whenever the two can reach each other, over your network or Tailscale, encrypted
either way; each must let other computers in (`PERRY_HOST=0.0.0.0`). One computer is main and runs schedules, reminders and Telegram;
another takes over while it is off. Ask Perry "do this on my PC" and the chat moves
there. See [docs/multi-device-sync.md](docs/multi-device-sync.md).

### Running it in the background

To keep the runner going without a terminal, and start it whenever you log in:

```bash
perry start                     # Perry's server and runner, from every login on
pnpm run service status         # also: start, stop, logs [-f], uninstall
```

Each OS's own service manager runs it, for your user only and without admin
rights:

- **macOS**: a launchd agent, `~/Library/LaunchAgents/com.perry.runner.plist`.
  Logs go to `~/.perry/logs/runner.log`.
- **Linux**: a systemd user unit, `~/.config/systemd/user/perry-runner.service`.
  Logs are in the journal (`pnpm run service logs`). A user unit stops when you
  log out; `loginctl enable-linger $USER` keeps it running and starts it at boot.
  Under WSL, systemd must be on (`[boot] systemd=true` in `/etc/wsl.conf`).
- **Windows**: a Task Scheduler task, "Perry runner", starts a console-free
  launcher at logon. `perry start` compiles it with Windows' .NET Framework
  compiler (`%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe`); no SDK
  install or administrator rights are needed. If that compiler is unavailable,
  startup reports the error without replacing the existing launcher. Unlike
  the task defaults, Perry has no time limit and keeps running on battery.
  `~/.perry/logs/runner.log` keeps UTC timestamps, the checkout/runtime versions,
  readiness and process failures. It rotates at 1 MiB, retaining three previous
  files. The desktop tray reports starting, ready or unavailable and offers
  **Open logs**, even when the dashboard cannot load. Readiness requires the
  backend and a recent check-in from this computer's live runner.

Windows background logs omit detailed child output, which can contain private
chat titles, commands or credentials. For full troubleshooting output, run
`perry stop`, then `perry run` in your own terminal; it uses the same checkout,
configuration and environment. An existing instance must be stopped first.
Perry never hides that terminal. A child that keeps failing is started again
after longer and longer waits, up to five minutes; the logs report each failure.
Use `perry stop` then `perry start` after fixing it to try at once.

The service remembers the `PATH` it was installed from (launchd and systemd
start services with a bare one), and any `PERRY_HOME`, `PERRY_PORT`, `PERRY_HOST`, `PERRY_CODEX_SANDBOX`,
`PERRY_CODEX_WINDOWS_SANDBOX` or `CODEX_HOME`, so reinstall it after changing
those or moving the repo. With no terminal to ask in, approvals are answered in
the dashboard. Stop the service before running the runner in a terminal with
the same token; a second runner refuses to start.

### Codex's sandbox

The runner asks Codex for its `workspace-write` sandbox: Codex may write in the
working directory, in `~/.perry/files` and in the temp folder, the network is
off, and anything else is asked for. How Codex enforces that depends on the OS:

- **macOS**: Seatbelt (`sandbox-exec`), part of macOS. Nothing to install.
- **Linux**: bubblewrap, which Codex ships with (Landlock is its older
  fallback). It needs unprivileged user namespaces, which desktop distributions
  and WSL 2 have. Inside Docker and similar containers they are usually off,
  and every sandboxed command fails; either allow them, or, since a container is
  already a sandbox, set `PERRY_CODEX_SANDBOX=danger-full-access`. Some
  distributions restrict user namespaces with AppArmor (Ubuntu 24.04 and later
  can); if sandboxed commands fail there, install the distribution's
  `bubblewrap` package, which Codex can use instead of its own.
- **Windows**: a restricted token. The runner uses Codex's unelevated sandbox,
  because the elevated one fails on long paths in Codex's own runtime. Set
  `PERRY_CODEX_WINDOWS_SANDBOX=elevated` to use Codex's choice instead.

`PERRY_CODEX_SANDBOX` overrides the mode on any OS: `read-only`,
`workspace-write` (the default) or `danger-full-access`. With
`danger-full-access` Codex asks for almost nothing, so keep it to machines that
are isolated already. `pnpm run doctor -- --machine` runs one sandboxed command
on macOS and Linux to show the sandbox works.

These sandbox settings apply to **Ask** chats, the default for a new install.
**Auto** uses a reviewer for commands instead of this sandbox. A chat set to **Full
access** (in its composer, with `/access full`, or by the default for new chats
in Settings → Access & approvals) runs every turn with `danger-full-access` whatever
`PERRY_CODEX_SANDBOX` says: computer commands run without sandbox approval prompts. Codex still
sends each command to the runner, which lets it through at once, so that a
chat put back on Ask or Auto while a reply runs is asked or reviewed from its
next command. `PERRY_CODEX_SANDBOX` still sets the sandbox of every Ask chat on that
machine, so with it set to `danger-full-access` even an Ask chat runs
unsandboxed, though Codex still asks there before anything it judges risky.

### Claude Code

Perry can also think with your Claude subscription, through the official
[Claude Code](https://code.claude.com) installed on your computer. It runs on
your own subscription, so its use counts against your plan's limits. Codex and
Claude Code can both be signed in on the same computer: each chat runs on the
engine of the model you pick for it, and the model pickers and `/model` list
both.

- **Signing in.** Perry never signs Claude Code in and never reads, copies or
  stores its credentials. Install Claude Code, then run `claude auth login` in a
  terminal on that computer; Settings → Engines shows what it says (for example "Claude
  Max", with the account's email in its menu) and the command to run while it is signed out. Perry
  doesn't sign it out either, since that would sign you out of Claude Code in
  your terminal too: run `claude auth logout` for that.
- **Models.** Claude Code's own list for your account, as its last session
  gave it; until one has run, a starting list (Default, Fable 5.2, Opus 5.5,
  Sonnet 5.5, Haiku 5.5).
  Chat names and the reviewer use its Haiku model on a Claude chat
  (`PERRY_CLAUDE_TITLE_MODEL`, `PERRY_CLAUDE_REVIEW_MODEL` pick another).
- **Access.** Ask uses Claude Code's default mode: anything that is not
  read-only is asked, in the dashboard or the runner's terminal. On macOS, Linux
  and WSL it runs in Claude Code's own sandbox, which lets sandboxed commands
  run; native Windows has no such sandbox, so there Ask relies on
  approvals alone. Auto lets edits in the working folders go ahead and sends
  every command to the reviewer. Full access lets edits go ahead and allows
  everything else without asking. A change of access while a reply runs
  switches Claude Code's mode from its next step.
- Your own Claude Code settings, `CLAUDE.md` files, hooks and MCP servers apply
  to Perry's Claude turns too, as they would in your terminal.
  `PERRY_CLAUDE_MCP=stdio` hands Perry's tools to Claude Code through
  `runner/mcp-bridge.ts` instead of over HTTP.

## Push to an Android phone

The iPhone app is pushed to through Expo's push service. An Android phone is pushed to by
Perry itself, straight to Firebase Cloud Messaging, with a Firebase service-account key that
stays on this computer:

| Variable | What |
|---|---|
| `PERRY_FCM_SERVICE_ACCOUNT` | Path of the Firebase Admin service-account key (JSON). Default `~/.perry-android/fcm-service-account.json`. |
| `PERRY_FCM_SERVICE_ACCOUNT_JSON` | The key's text, instead of a path. |

Without a key nothing is sent to Android phones, and the app says so in Settings →
Notifications; add it and Perry finds it within a minute. Keep the key outside any repository
(`chmod 600`). The app's side, and how to get both files, is in `mobile/README.md`.

## Perry's folder on your machine

Perry's server and the runner create `~/.perry`, the way Claude Code has `~/.claude`
and Codex has `~/.codex`. Set `PERRY_HOME` to put it somewhere else. On macOS and
Linux only your own user can open it.

```
~/.perry/
  perry.sqlite     everything Perry knows: chats, memory, USER.md, tasks, jobs, runs
  storage/         files that came from or go to Telegram
  workspace/       where Codex works, unless you chose another folder
  runner.json      how this machine's runner connects
  uploads/         files you attach in chat
  files/           the agent's own folder for what it makes
  skills/          the agent's skills, one folder each with a SKILL.md
  codex-results/   finished Codex turns not yet delivered
  logs/            the runner's output as a service (macOS, Windows)
  service/         the Windows task's launcher
```

Paths work as each OS writes them: `/Users/...` on macOS, `/home/...` on Linux,
`C:\Users\...` on Windows, spaces and non-ASCII names included.

Chat media stays on your machine. Files you attach land in `uploads/`, the
agent saves what it makes wherever it decides (usually `files/`), and the
dashboard serves each file from where it is, only to someone holding the
dashboard key. Files sent to or from Telegram are kept in `storage/`, each under
a random 128-bit id; reading one needs the dashboard session, the key, a
connected computer's token or a signed link that expires within the hour.

To keep Perry's data safe, back up `~/.perry` (stop Perry first, so the database
is not copied mid-write). Moving to another computer is the same: copy it over.

## Dashboard

```bash
pnpm run dev
```

Open http://localhost:7377 and paste the dashboard key the wizard printed. It
is also in `.env.local`.

The chat workspace keeps separate web conversations. Use **New chat** to start
one, search titles or message text with **Ctrl+K**, rename or delete a chat from
its sidebar menu, or choose **Branch from here** on a message to continue from
that point in a separate thread. Each chat shows a stable session ID in the
sidebar and header; the header copies the full ID. Older messages load on demand. Web chats share
Perry's saved memories with Telegram while keeping their histories separate.

The sidebar holds New chat, Search, Board, To-dos, Riff, Meetings, Library,
your projects and your chats. Board brings together work, schedules and
decisions that need you. At the bottom are the desktop pet and one row: your
avatar, which opens the account menu (Pause, the theme, Report a problem and Sign
out), icons for Settings, Brain, Apps & skills and Usage, and the update button.
With the sidebar folded to icons, the avatar's menu also holds those four. Settings
puts everything else in sections down its left: General, Engines, Devices,
Access & approvals, Approval rules, Notifications, Telegram, WhatsApp, Perry,
People, Logins & secrets, Dashboard key, Internet and Activity log. Each key is entered
beside what it unlocks: the Telegram bot token in Telegram, the Gemini API key
in Engines, and the Composio key in Settings › Connected apps. Engines shows the default engine,
and each engine's account on each connected machine with how much of its plan is used; Devices holds paired phones and desktop apps, connected computers and sync; the activity log lists every run with session filters,
tools, tokens, errors, and a link back to each web chat.

The key is a bearer token for one person, not a login system. Localhost does
not bypass it, because a dashboard that can read your memory should not be open
to anything else running on your machine. A browser hands the key to Perry once
(from `perry open`'s link or the unlock form) and gets back an `HttpOnly`,
`SameSite=Strict` session cookie, so no script on the page can read the key.
The CLI, the runner and the desktop pet send their keys with each request as
before.

Perry's server listens on this computer alone (127.0.0.1) by default, so
nothing else on your network can reach the dashboard, say on public Wi-Fi.
To open it from a phone or another computer on your network or your
Tailscale, let them in: answer Yes when `perry setup` asks (or run it with
`--lan`), or put `PERRY_HOST=0.0.0.0` in `.env.local`, then run `perry stop`
followed by `perry start`. They still need the dashboard key; nothing is opened
to the internet, and Perry never forwards a port. While it listens on the
network, `perry status` and `perry open` say so, and `perry status` lists the
addresses to use. `PERRY_HOST=127.0.0.1` keeps it to this computer again. Over
Tailscale the traffic is encrypted; on a local network it is plain HTTP, so use
one you trust. Perry's own runner and desktop pet on this computer always reach
it at 127.0.0.1.

### Reaching Perry from elsewhere

`perry remote` gives Perry an https address, `https://<computer>.<tailnet>.ts.net`,
without widening where Perry listens: `tailscale serve` answers on port 443 and
passes requests to 127.0.0.1. Only devices signed in to your tailnet can open
it; it never uses Funnel. It needs [Tailscale](https://tailscale.com/download)
signed in on this computer and your phone, with MagicDNS and HTTPS Certificates
on in the [admin console](https://login.tailscale.com/admin/dns). On Linux, run
`sudo tailscale set --operator=$USER` once if it says access is denied.
`perry status` shows the address, and `perry remote off` removes what Perry set
and nothing else: an address already in use on port 443 is never replaced.

Runners on other computers must be updated along with Perry: the live change
stream (`/api/backend/events`) now asks for a key or token.

**Upgrading from an earlier Perry:** an install with no `PERRY_HOST` used to
listen on every address and now listens on this computer alone. If a phone,
another computer's runner or pet, or a synced Perry reached it, put
`PERRY_HOST=0.0.0.0` in `.env.local` (or run `perry setup`, which asks), then
`perry stop` and `perry start`. An install that set `PERRY_HOST` keeps it.

### The desktop pet on another computer

On macOS, installing the pet adds **Perry Pet** to Applications (or to your
user's Applications folder if the system folder is unavailable). Open it
from Finder to bring the pet back.

`perry pet` puts him on the computer Perry runs on. For a laptop beside it,
once Perry lets other computers in (above): Settings → Perry → **Add a
computer** makes a pairing code, good once and
for ten minutes, and shows a line to paste in a terminal there. It installs
only the pet (Git, Node.js and pnpm if missing, the `pet/` folder of this repo
into `~/perry-pet`, and Electron), trades the code for that computer's own key,
and starts him there, and at every login:

```bat
powershell -c "Set-Item Env:PERRY_PET 'http://192.168.1.20:7377 ABCD-EFGH'; irm https://raw.githubusercontent.com/TheM1N9/perry/main/install.ps1 | iex"
```

```bash
curl -fsSL https://raw.githubusercontent.com/TheM1N9/perry/main/install.sh | PERRY_PET='http://192.168.1.20:7377 ABCD-EFGH' sh
```

That key opens only what the pet shows (chats, to-dos, what needs you, his
check-ins), not the rest of the dashboard; opened from him there, the dashboard
asks for its own key. Each computer is listed in Settings → Perry with when it was last
heard from; **Remove** takes its key away at once. Reminders go to your phone
only when every pet has seen you gone, and Perry looks at the screen you were
at last. `node ~/perry-pet/pet/connect.js off` stops him there; running the
line again with a new code pairs him again and updates him.

### The desktop app

`perry desktop` opens the dashboard in a window of its own, with a tray
(Needs you, pause, the pet) and notifications for approvals, questions and
finished replies. On another computer, install it from the desktop
installers and pair it by code from Settings → Devices. The installers are
unsigned until the signing certificates are added;
[docs/desktop-install.md](docs/desktop-install.md) says where to get them and
how to open them past Gatekeeper and SmartScreen meanwhile.

## Other commands

| Command | What it does |
|---|---|
| `pnpm run doctor` | Checks every moving part and names the broken one. Changes nothing. |
| `pnpm run doctor -- --machine` | Only this machine: Bun, each engine's CLI (with Codex's sign-in and sandbox), the runner, the service. |
| `pnpm run service <command>` | The runner as a background service: `install`, `uninstall`, `start`, `stop`, `status`, `logs`. `--dry-run` shows what it would do. |
| `pnpm run smoke` | The runner's parts on this OS, with no server or engine. CI runs it on all three, along with a `perry setup` that has no one to ask. |
| `pnpm run pair` | Fresh pairing code, for an expired one or a new chat. |
| `pnpm run codegen` | After adding or removing a file in `convex/`: its types and the server's list of functions. |

`pnpm run doctor` is the first thing to run when something seems wrong. It
checks this machine (Bun, each engine's CLI, Codex's sign-in and sandbox, the
runner and its service), the local env file, Perry's server and its database,
the bot token and whether Telegram is being polled, whether anyone has claimed
the install, and which default engine is chosen.

## Giving Perry to someone else

Send them the repo. `perry setup` gives them their own Perry on their own
computer, with separate everything. Your memories, keys, and conversations stay
on your computer and are never visible to theirs.

Each install is for one owner. The dashboard key is a single bearer token and
memories are shared within that install. A hosted service for several owners
would need accounts and isolation throughout its data, files and tools.

## Troubleshooting

**Perry will not answer.** `pnpm run doctor`. If ownership is unclaimed, send the
pairing code. If Perry's server is not answering, `perry start`, and
`perry logs` says why it stopped.

**"That broke: ..." in chat.** Perry reports failures instead of swallowing
them. Check `perry logs` and **Settings → Activity log** for details.

**"Perry has no default engine yet" in chat.** Perry never picks an engine for
you. Choose one in Settings → Engines, or pick a model for that chat,
and send the message again.

**"This chat's computer is offline" in chat.** Every reply comes from an engine
on a connected machine. Open Perry on that computer (or run `perry start` there,
where he runs without the app) and check the engine's account in Settings → Engines.

**Codex's commands all fail on Linux.** Its sandbox needs user namespaces; see
"Codex's sandbox" above, and run `pnpm run doctor -- --machine`.
