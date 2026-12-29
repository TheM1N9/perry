<p align="center">
  <img src="site/public/og.png" alt="Perry, a personal AI assistant that runs on your computer" width="640">
</p>

# Perry

A personal AI assistant that runs on your computer. Chat on the web, WhatsApp or Telegram. Perry remembers your preferences, works with your files and connected accounts, and keeps track of work between conversations.

Use your own coding-agent account: Codex with ChatGPT, Claude Code with Claude, Grok Build, Cursor, fx, Kiro, Muse Code, Pi, OpenCode, GitHub Copilot, Factory Droid, Kimi Code, Devin, the Gemini CLI, or Antigravity (experimental). Perry installs any of them from Settings → Engines, except fx and Kiro on Windows, which have no Windows build. Usage counts against the engine's plan. Optional integrations and cloud services can have their own costs.

**Download:** [Mac](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-mac-arm64.dmg) · [Windows](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-win-x64.exe) · [Linux AppImage](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-linux-x86_64.AppImage) · [Debian / Ubuntu](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-linux-amd64.deb)

[Install](#install) · [What's new](#whats-new) · [Setup guide](INSTALL.md) · [Download source ZIP](https://github.com/TheM1N9/perry/archive/refs/heads/main.zip) · [Report an issue](https://github.com/TheM1N9/perry/issues)

## Install

**Works on Windows, macOS and Linux.** Have an account for the engine you want Perry to use.

### With the desktop app (no terminal)

Download the Perry app for your system. Each link downloads the installer from the latest nightly build:

| System | Download |
| --- | --- |
| Mac with Apple Silicon (M1 or later), macOS 13+ | [Perry-mac-arm64.dmg](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-mac-arm64.dmg) |
| Windows (x64) | [Perry-win-x64.exe](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-win-x64.exe) |
| Linux, any distribution (x64) | [Perry-linux-x86_64.AppImage](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-linux-x86_64.AppImage) |
| Debian or Ubuntu (x64) | [Perry-linux-amd64.deb](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-linux-amd64.deb) |

The installers aren't signed yet, so macOS and Windows ask you to confirm the first time you open Perry. [docs/desktop-install.md](docs/desktop-install.md#macos) shows how, for each system. Checksums are in [SHA256SUMS](https://github.com/TheM1N9/perry/releases/download/nightly/SHA256SUMS); every file is on the [nightly release page](https://github.com/TheM1N9/perry/releases/tag/nightly).

Open the app and choose **Set up Perry on this computer**. The app carries Perry, built for your system: it puts him in Perry's own folder and starts him in the background, with nothing to download or build; nothing else on your computer changes and nothing needs an administrator. The dashboard then opens and asks which engine Perry should use, installs it with a button, and signs you in with another. Already running Perry on another computer? Choose **Pair with your Perry on another computer** instead.

### Or with a command

The installer checks for the required tools, adds missing dependencies, and guides you through engine sign-in and setup.

#### Windows

Paste this into **PowerShell or Command Prompt**:

```bat
powershell -c "irm https://raw.githubusercontent.com/TheM1N9/perry/main/install.ps1 | iex"
```

Open a new terminal after installation to use the `perry` command.

#### macOS or Linux

Paste this into **Terminal**:

```sh
curl -fsSL https://raw.githubusercontent.com/TheM1N9/perry/main/install.sh | sh
```

The installer puts Perry's prebuilt release for your computer in `~/.perry`, with a Node.js of its own, so nothing is compiled and nothing else needs installing, then opens your dashboard. Run it again to update. Perry runs in the background and starts when you log in. Setup asks which engine to use and offers to install and sign in to it. You can skip Telegram and start with web chat alone.

Want to inspect the installer first? Read [install.ps1](install.ps1) or [install.sh](install.sh). For requirements, server setup and troubleshooting, see [INSTALL.md](INSTALL.md).

### Your first conversation

1. Open the dashboard with `perry open`.
2. Check your engine in **Settings → Engines** and choose a model for your chat.
3. Try: **“Remember that I prefer short replies”** or **“Remind me to call Sam tomorrow at 2 PM.”**
4. Connect email, calendars or other services under **Apps & skills** when you need them. Link WhatsApp or Telegram from Settings if you want to chat on your phone.

When Perry starts an external worker from a chat (a Claude or Codex session working on its own), it
supervises it: the worker is listed in that chat's Agents panel, and however it ends, even in a crash,
the chat hears about it. See [worker webhooks](docs/workers.md).

Your computer needs to stay on and connected for Perry to answer or run scheduled work.

<details>
<summary>Install from source or on a server</summary>

For a checkout you can change, `sh -s -- --source` (macOS, Linux) or `Set-Item Env:PERRY_SOURCE 1` (Windows) makes the installer clone Perry into `~/perry` and install Git, Node.js, pnpm and Bun where missing. Or install Git, Node.js 22.16 or newer (not 23), pnpm and Bun yourself, then run:

```sh
git clone https://github.com/TheM1N9/perry.git
cd perry
pnpm install
pnpm perry setup
```

For an unattended macOS or Linux install, choose the engine explicitly:

```sh
curl -fsSL https://raw.githubusercontent.com/TheM1N9/perry/main/install.sh | sh -s -- --engine claude
```

On Windows:

```bat
powershell -c "Set-Item Env:PERRY_ENGINE claude; irm https://raw.githubusercontent.com/TheM1N9/perry/main/install.ps1 | iex"
```

Supported engine names are `codex`, `claude`, `grok`, `cursor`, `fx`, `kiro`, `muse`, `pi`, `opencode`, `copilot`, `droid`, `kimi`, `devin`, `gemini` and `antigravity` (`fx` and `kiro` on macOS and Linux only). Setup stops if an unattended install has no engine selected. See [INSTALL.md](INSTALL.md) for remote computers, network access and the optional desktop pet.

</details>

## What Perry can do

| You ask | Perry does |
| --- | --- |
| “What's on my calendar? Draft a reply to this email.” | Reads connected accounts and prepares the reply. Gmail, Google Calendar, GitHub and other integrations use [Composio](https://composio.dev). |
| “Clean up my Downloads folder.” | Works with local files and commands under the chat's access settings. |
| “Every weekday at 8, brief me on my calendar.” | Runs a scheduled job in your timezone. Reminders stay on your to-do list until completed. |
| “Tell me when this page changes.” | Watches the page and reports matching changes. |
| “Catch me up on what people are saying about AI hiring today.” | Scrolls Hacker News, Reddit, Lobsters, Google News, Product Hunt, RSS and your connected YouTube with no keys (X, TikTok and Instagram with a key you add), then groups the best posts into stories with links. A daily scroll says nothing when nothing new turned up. See [docs/scroll.md](docs/scroll.md). |
| “Research these options and come back with a recommendation.” | Runs a background task and returns its result or a specific question to the originating chat. |
| “Note this down.” | Saves an editable Brain page. Projects keep related chats and notes together. |
| “Send this to me on WhatsApp. I'll continue there.” | Sends the conversation to your paired app with a recap. |
| “Do this on my PC.” | With Perry synced on several computers, moves the chat to that computer and carries on there, with its files and apps. See [multi-device sync](docs/multi-device-sync.md). |

**Perry can also start useful work.** Periodic checks of connected email and calendars can uncover something relevant to your plans or active goals. Perry can research it and prepare a concrete next step. Board shows the task, its reason and its progress. Automatic preparation stays read-only for accounts; consequential actions still need your approval.

**Decisions keep their context.** Answer a task's question in chat to continue that same task. Perry considers urgency and earlier follow-ups before asking again. You can snooze, cancel or pause work from the dashboard.

## Voice and the desktop pet

- **Talk instead of typing.** Use voice input in the dashboard or hold the desktop pet's hotkey. The pet's voice input is transcribed on your machine.
- **Take meeting notes.** The optional pet can detect microphone activity and suggest recording. You choose when recording starts. Calendar connections help it suggest upcoming meetings. Transcription is local by default; optional Groq transcription sends audio to Groq.
- **Ask about your screen.** Show the pet your current window or let Perry look when your question needs it. The chat shows the captured picture. Screen access can be turned off in Settings.

Run `perry pet` to enable the desktop companion. In **Settings → Perry**, choose his name, personality, voice input and screen position. Turn off seasonal outfits or reactions there too. Meetings and transcription are on the same page. See the [setup guide](INSTALL.md) for supported platforms and remote pet pairing.

## Phone and desktop apps

- **Perry on your phone.** The app in `mobile/` (iPhone and Android) pairs with Perry from **Settings → Devices**: Chats, the Board, To-dos and the Library, with notifications, and Settings behind the gear on Chats. What needs the computer is listed there under **On your computer**. See [mobile/README.md](mobile/README.md).
- **The desktop app.** `perry desktop` opens the dashboard in its own window, with a tray, notifications for what needs you, and the pet as a mode of it. On another computer it pairs by code. Installers for macOS, Windows and Linux are built in CI and published with each nightly and release, unsigned until the owner adds the signing certificates: [docs/desktop-install.md](docs/desktop-install.md) says how to get past Gatekeeper and SmartScreen meanwhile.

## What's new

Recent changes on `main` include:

- **Perry's browser stays in the sidebar.** It no longer opens a Chrome window on your computer; the chat's browser panel shows it, and **Open in a desktop window** in its menu brings the window back. The chat panel opens on the browser by itself when Perry starts using it. Searches from it are no longer turned away by Google's "unusual traffic" page.
- **Update synced computers together.** Paired phones and desktop apps add new fields to Perry's data, so computers that sync with each other pause syncing (Settings → Devices shows **Update Perry**) until every one of them is updated. Nothing is lost; sync catches up once they match.
- **Perry on several computers.** Pair computers in Settings → Devices → Sync: each keeps all of Perry and works on its own, changes go both ways, and Perry can move a chat to another computer when you ask ("do this on my PC").
- **Scroll a topic.** Ask what people are posting about something in the last 6 hours to a week. Perry searches the platforms it can reach, remembers what it already showed you, and says which platforms are not set up.
- **Approved work continues after outside reads.** Reading a webpage or account result no longer forces another approval for an already authorized account workflow. Outside content remains untrusted, and consequential-action confirmations remain.
- **Autonomous work and decision follow-through.** Perry can start bounded preparation, keep one task for an issue and resume it when you answer. Board shows waiting decisions and follow-ups.
- **Riff voice document editing.** Dictate a document and revise it through its own editing conversation.
- **GitHub token connections.** Connect GitHub with a personal access token as an alternative to OAuth, using the permissions granted to that token.
- **Voice, meetings and recovery improvements.** Recent updates improve voice input, meeting prompts and local transcription, message delivery, interrupted work and HTTP image attachments.
- **Privacy controls.** Usage diagnostics leave out messages, files and keys, and turn off in Settings → Privacy.

See [merged pull requests](https://github.com/TheM1N9/perry/pulls?q=is%3Apr+is%3Amerged) for the full history.

## Everyday commands

| Command | Purpose |
| --- | --- |
| `perry open` | Start Perry if needed and open the unlocked dashboard. |
| `perry status` | Check whether Perry is running. |
| `perry remote` | An https address for your phone and other computers, over Tailscale. `perry remote off` removes it. |
| `perry logs` | Follow service logs until Ctrl+C. Use `--no-follow` for recent lines only. |
| `perry doctor` | Check setup and find problems. |
| `perry update` | Update and restart Perry through the supported updater. |
| `perry pet` | Start the desktop pet. |
| `perry pet off` | Turn the pet off. |
| `perry desktop` | Open the desktop app: the dashboard in its own window, with a tray. |
| `perry stop` / `perry start` | Stop or start Perry. |

The dashboard and pet show available updates. Perry can also update around 4 AM in your timezone when idle; control automatic updates in **Settings → General**.

## Access and privacy

**Choose access per chat:** Ask requests approval for computer actions that need it; Auto reviews requests and handles routine ones; Full access permits computer work without those approval prompts. The engine's own capabilities and settings still matter. See the [setup guide](INSTALL.md) for engine-specific behaviour.

Sending, publishing, deleting or spending still requires the appropriate owner approval. Reading outside content does not authorize new actions or let a source rewrite your preferences. Each reply has an activity trace of its tool calls and computer work.

**Answer preferences.** In a chat outside a project, say “Always keep answers short and use bullet points” to save both defaults without a review. Edit or remove them in **Settings → How you write & like answers**, or undo a recent change in **Brain**. Turning off **Remember answer preferences** stops new saves and keeps your existing choices.

**Outside reports.** Turn on **Settings → What Perry knows about you → File progress updates** to keep short reports about uploads, the Approve button and rules pages in your journal, a project’s Journey or Things to remember. They stay marked as outside information. The switch starts off. Turning it off again keeps new reports of this kind in Imported references and leaves old entries where they are.

**Your data lives on your computer.** Chats, memory, notes and attachments are kept under `~/.perry`, with SQLite as the local database. Back up that folder while Perry is stopped. Each installation has its own data; a dashboard is intended for one owner. Keep its dashboard key private.

The selected engine and connected services receive the content needed for your request. Composio manages connected-account credentials. WhatsApp uses an unofficial connection; a separate number is recommended.

Perry shares usage diagnostics with PostHog by default: pages opened, features used, speed and error types. They exclude message and file contents, credentials and session recordings. Turn them off in **Settings → Privacy** for each browser. The installer also sends an install count; set `PERRY_TELEMETRY_DISABLED=1` before installing to stop it.

## Need help?

Start with `perry doctor`, then check `perry logs`.

- **Perry won't answer:** check **Settings → Engines**, sign in to the selected engine and make sure the computer is online.
- **No default engine:** choose one in **Settings → Engines** or choose a model for the chat.
- **An integration fails:** reconnect the intended account under **Apps & skills**.
- **Installation or network trouble:** follow [INSTALL.md](INSTALL.md), or [open an issue](https://github.com/TheM1N9/perry/issues) with your OS and the error. Leave out keys and private content.

## Contributing and license

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers development and checks. Perry is [MIT licensed](LICENSE).

Inspired by [OpenClaw](https://github.com/openclaw/openclaw). Parts are adapted from Vercel's [eve](https://github.com/vercel/eve) under Apache 2.0; see [NOTICE](NOTICE). Voice input follows [OpenWhispr](https://github.com/OpenWhispr/openwhispr), and the desktop companion draws on [Petodo](https://www.petodoapp.com/petodo/).
