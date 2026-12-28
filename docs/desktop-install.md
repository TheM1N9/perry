# Installing the Perry desktop app

The desktop app is the Electron app in `pet/`, packaged. It connects to a
Perry you already run (see [INSTALL.md](../INSTALL.md)), on this computer or,
paired by code, on another; or, on a computer with nothing on it, its first
screen sets Perry up here. The app carries Perry prebuilt, built for its system
from the same commit: **Set up Perry on this computer** copies him into
`~/.perry/runtime/versions/<version>` (where the `perry` command's releases go,
so the app and the command share one Perry), saves his settings in
`~/.perry/settings.env`, and starts him in the background on the Node.js he
carries, whose npm also installs engines (Codex, Claude Code, Pi, …) on a
computer with no Node.js of its own, with progress, plain words when a step
fails, and Try again. Nothing is downloaded or built: no terminal, no
git and no administrator. On a Mac, move the app to Applications first, since
Perry starts from where the app is. The dashboard's first page then installs an
engine (Settings → Engines, **Install**) and signs in to it.

The app includes its own Node.js runtime. You can set up, quit and reopen Perry
without installing a separate CLI. If startup files in your profile are missing
or empty, the app can restore them from the bundled release. If Perry asks for a
newer version, install that version or later and keep your `~/.perry` folder.

The installed app is Perry. Opening it starts everything he needs, and it brings
him back by itself if he goes down. Closing the window leaves him working from
the menu bar or tray. **Quit Perry** turns him off completely, with any reply or
job in progress (it asks first if there is one), and he stays off, after a
restart of the computer too, until the app is opened again, by you or by
**Open at login**. Restarting him, checking for problems and his logs are under
**Troubleshooting** in his menu. Without the app, the `perry` command runs him
as a background service, as before.

An app from before it carried Perry set him up differently: it downloaded
Node.js, Bun and pnpm into `~/.perry/runtime`, his source into `~/.perry/app`
(his settings in its `.env.local`), and built him there. Opening a newer app
over that moves him by itself, with the same checklist titled **Updating
Perry**: it stops him, keeps his settings (as `~/.perry/settings.env`, the
dashboard key and port unchanged, so paired phones and computers keep working),
starts the carried Perry in his place, and then removes `~/.perry/app` and
those three tools. His chats, files and engines in `~/.perry` stay where they
are. A `~/.perry/settings.env` that was there already, and differs, is kept as
`settings.env.before-move`.

The app keeps itself up to date from the releases it came from: a nightly
(built from `main`, versioned `1.2.0-nightly.41`) from the nightly
pre-release, a stable one (from a `v1.2.0` tag) from the latest release. On
Windows, in the AppImage and in a signed Mac app, a newer app downloads in the
background and goes in when you quit Perry, or at once with **Restart to
update** in Perry's menu. In an unsigned Mac app (macOS updates only a signed
one) and from the deb (which needs your password to install), the menu offers
**Download Perry …** instead, which opens the release to download it from.

Opened again, a newer app carries a newer Perry, and moves him onto it by
itself with the same **Updating Perry** checklist: the Perry before stops,
`~/.perry/runtime/current` points at the new release (the one before is kept),
and his service is written for it. His settings and data don't change. It never
moves him onto an older release than the one he runs, so a Perry the perry
command updated further stays as he is. Settings → General → Updates on the
dashboard updates him too, from the same releases.

`perry pet`, which runs the same app from source, works as before. It carries
no Perry, so its **Set up Perry on this computer** downloads the newest release
of his channel (nightly, or `PERRY_CHANNEL=stable`) into the same folder,
checked against the release's `SHA256SUMS`, and goes on as above.

Until the owner adds the signing certificates (see [Signing](#signing)), the
installers are **not signed**, so macOS and Windows ask you to confirm the first
run. Only open one you downloaded from this repository's releases or workflow
runs, or built yourself.

## Get an installer

Download the latest nightly installer for your system directly (the file names stay the same from build to build, so these links always fetch the newest one):

| System | File |
|---|---|
| Mac with Apple Silicon | [`Perry-mac-arm64.dmg`](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-mac-arm64.dmg) |
| Windows (x64) | [`Perry-win-x64.exe`](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-win-x64.exe) |
| Linux, any distribution (x64) | [`Perry-linux-x86_64.AppImage`](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-linux-x86_64.AppImage) |
| Debian, Ubuntu (x64) | [`Perry-linux-amd64.deb`](https://github.com/TheM1N9/perry/releases/download/nightly/Perry-linux-amd64.deb) |

Checksums: [`SHA256SUMS`](https://github.com/TheM1N9/perry/releases/download/nightly/SHA256SUMS). All files: the [nightly release](https://github.com/TheM1N9/perry/releases/tag/nightly).

For a build of a branch or a pull request, in GitHub open **Actions → Desktop installers**, pick a run, and download the
artifact for your system (kept for 14 days; you need to be signed in). It is a
zip with the installer in it. **Run workflow** on that page builds a fresh one.
To share an installer, take one from a run on `main`, or from the nightly
pre-release: it carries Perry from that commit, and a pull request's run carries
him from that pull request.

## macOS

**Perry needs a Mac with Apple Silicon (M1 or later) and macOS 13 (Ventura)
or later.** There is no Intel Mac app. Electron, which the app is made with,
needs macOS 13 too, so on an older Mac macOS itself refuses to open the app.

Open the dmg and drag **Perry** to Applications. Opening it the first time,
macOS says it is from an unidentified developer, or that Apple could not verify
it.

- **macOS 15 and later:** try to open Perry once, close the warning, then go to
  **System Settings → Privacy & Security**, scroll to Security and choose
  **Open Anyway**. Confirm with your password.
- **macOS 14 and earlier:** in Applications, right-click (or Control-click)
  Perry, choose **Open**, then **Open** again. **Open Anyway** in Privacy &
  Security works too.

If macOS says the app is **damaged**, the download's quarantine mark is the
usual cause. For a build you trust:
`xattr -dr com.apple.quarantine /Applications/Perry.app`.

macOS asks for the microphone, Screen Recording and Accessibility when you first
use the feature that needs each. An ad hoc signature changes with every build,
so after installing a newer one macOS may ask again; if a permission shows as on
but does not work, remove Perry from that list in Privacy & Security and add it
again.

If Perry stops opening after **Quit Perry**, reopen it from Applications.
Perry reloads its background service if macOS has unloaded it. A service that
crashes can take about 30 seconds to restart.

## Windows

Run the `.exe`. When SmartScreen says **Windows protected your PC**, choose
**More info → Run anyway**. It installs for your account only, with no
administrator prompt, and starts Perry. Uninstall it from **Settings → Apps**.

The desktop app includes Node.js and its background launcher. You can set up
and reopen Perry without installing the CLI. Windows Task Scheduler runs the
**Perry runner** task under your account.

If setup stops, expand **Details**. If Perry reports a busy port, close the
program using that port if you recognize it. If Perry names Task Scheduler,
check whether your account can create and run scheduled tasks. Then choose
**Try again**. Keep `%USERPROFILE%\.perry` in place so Perry can reuse your
settings and chats.

## Linux

**AppImage** — make it executable and run it:

```bash
chmod +x Perry-*.AppImage
./Perry-*.AppImage
```

It needs no `libfuse2`. Keep the file somewhere permanent. Where the system does
not allow unprivileged user namespaces (Ubuntu 23.10 and later, by default), the
AppImage starts Electron with `--no-sandbox`; the deb keeps the sandbox, so
prefer it on those systems.

**deb** — install with apt, which brings its dependencies:

```bash
sudo apt install ./Perry-*.deb
perry-desktop
```

It is also in the applications menu as **Perry**. The command is
`perry-desktop`; `perry` stays Perry's own CLI. Remove it with
`sudo apt remove perry-desktop`.

Perry uses your systemd user session to run in the background. On GNOME, a tray
icon needs the AppIndicator extension. Without a tray, open Perry from the
applications menu or launch the AppImage again to bring the window back.

## Connecting it

**On Perry's own computer** there is nothing to enter. The installed app
reads the dashboard key from `~/.perry/settings.env` and runs the release in
`~/.perry/runtime/current` directly. If you set up Perry from a source
checkout, the app follows that checkout's launcher and reads its `.env.local`.

**On another computer** it asks to pair: on Perry's computer open Settings →
Devices → **Pair a phone or computer**, then enter the address and code it
shows. Perry's computer has to be reachable from the other one (Tailscale or
the same network). Removing the device there signs the app out.

## Build it yourself

On the system you are building for, with Node.js 22.16 or newer (not 23) and pnpm:

```bash
pnpm install --dir pet/installer --frozen-lockfile
pnpm --dir pet/installer run dist     # installers in pet/installer/dist/out
pnpm --dir pet/installer run smoke    # the packaged app loads its native libraries
```

A Mac builds for Apple Silicon only. A deb needs `ar` (package `binutils`).

`pet/installer` has its own lockfile, so `perry pet` installs none of it. It
uses [electron-builder](https://www.electron.build): one tool for all five
formats, ad hoc Mac signing without a certificate, and signing and notarisation
switched on by the certificates' variables (see [Signing](#signing)). The native libraries (`uiohook-napi`, ONNX Runtime,
sharp) are Node-API builds that need no compiling against Electron; they are
unpacked from `app.asar` so the system can load them.

## Signing

The workflow signs the installers as soon as the certificates are added as
repository secrets (Settings → Secrets and variables → Actions), and builds them
unsigned, as today, while they aren't: nothing else changes. Only a build of
`main` or a `v*` tag is handed them, never a pull request's or another
branch's, which keep the ad hoc Mac signature. `pet/installer/build.mjs` reads them as electron-builder's
own variables (`CSC_LINK`, `APPLE_ID`, …), and its log says whether it signed.

### macOS: sign and notarise

Signed, the app runs under the hardened runtime
(`pet/installer/entitlements.mac.plist`), each dmg gets a zip beside it, and an
installed app updates itself from the zip like the Windows one.

1. Join the Apple Developer Program ($99 a year).
2. Create a **Developer ID Application** certificate (Xcode → Settings →
   Accounts → Manage Certificates), and export it with its key from Keychain
   Access as a `.p12` with a password.
3. Create an app-specific password for the Apple Account
   ([account.apple.com](https://account.apple.com) → Sign-In and Security), and
   note the team ID (developer.apple.com → Account → Membership details).
4. Add these secrets:

   | Secret | Value |
   |---|---|
   | `MAC_CERTIFICATE` | the `.p12`, base64 (`base64 -i cert.p12`) |
   | `MAC_CERTIFICATE_PASSWORD` | its password |
   | `APPLE_ID` | the Apple Account's email |
   | `APPLE_APP_SPECIFIC_PASSWORD` | the app-specific password |
   | `APPLE_TEAM_ID` | the team ID |

   The first two alone sign without notarising, which macOS still warns about
   on first open.
5. Check a downloaded build: `spctl -a -vv /Applications/Perry.app` says
   `source=Notarized Developer ID`. Try talking to him and meeting notes, which
   load native libraries under the hardened runtime.

The first signed app can't replace an unsigned one: someone on an unsigned app
downloads the signed one once (its menu offers it), and it updates itself from
then on.

### Windows: sign

Either of these:

- **A `.pfx` certificate** you hold with its key:

  | Secret | Value |
  |---|---|
  | `WINDOWS_CERTIFICATE` | the `.pfx`, base64 |
  | `WINDOWS_CERTIFICATE_PASSWORD` | its password |

- **Azure Trusted Signing** (Artifact Signing), as new certificate keys live in
  hardware or a cloud service; check who is eligible before paying. Create the
  signing account, verify your identity, create a certificate profile, and an
  app registration with the signer role on it, then add:

  | Secret | Value |
  |---|---|
  | `AZURE_TENANT_ID` | the app registration's tenant |
  | `AZURE_CLIENT_ID` | its client ID |
  | `AZURE_CLIENT_SECRET` | a client secret for it |
  | `AZURE_SIGNING_ENDPOINT` | the account's endpoint, e.g. `https://eus.codesigning.azure.net` |
  | `AZURE_SIGNING_ACCOUNT` | the signing account's name |
  | `AZURE_SIGNING_PROFILE` | the certificate profile's name |
  | `AZURE_SIGNING_PUBLISHER` | the certificate's subject name, as on the certificate |

  With both, the `.pfx` is used.

A newly signed app can still show SmartScreen until its publisher has built up
reputation.

### Linux

Neither format is signed here, and neither system asks. Publishing an apt
repository, which would need a GPG key, is a separate piece of work.

## Desktop control in chats

Turn **Settings → Desktop pet → Screen access in chats** off to disable desktop
tools. The Look shortcut still lets you share a picture yourself. Ask and Auto
show each step for approval in Perry. Full acts directly. Stop in the chat
withdraws the request. A click or text already delivered cannot be undone.

Perry reads the app's accessibility controls first. When a visual check is
needed, screenshots default to a JPEG of the front window, at most 1280 pixels
on the long side. A region uses global desktop coordinates and keeps the
source resolution. For each axis, add the image pixel coordinate multiplied by
`pointsPerPixel` to the origin in `bounds`. Round to the nearest desktop point.
When the system does not provide a window position, use `read_ui` for coordinates.

One `act` call can include up to eight known clicks, text entries, key presses
or scrolls for one app. Ask and Auto still require individual approvals.
Sensitive steps use the same countdown as individual actions. Perry waits for
150 ms of stable controls after each step, up to 3 seconds on slow apps. If it cannot
verify stability, it stops before the next step. Check the result before retrying.

From the first action that operates an app until the turn ends, the pet shows
a floating **Stop** button. Move the mouse, click, scroll or press a key to
pause. Choose **Resume** and let the pointer settle. Perry must check the screen
again before acting.
Press **Esc** twice within 600 ms, press the Look shortcut again or click
**Stop** to stop the reply. Activity detection stays local. Perry receives
only an activity signal or an Escape press, never the text you type.

Ask “Show me how” to have Perry point out one control at a time. Bring
the app to the front and click through the hint yourself. Only a click
inside the target advances the lesson. The helper reports a hit or miss,
without sharing click coordinates. A step waits up to two minutes. Scroll,
press a key or close the window to dismiss the hint. You can change hint
colour and text size in **Settings → Desktop pet → On-screen hints**.
Pointing needs owner input detection and is unavailable on Wayland.

On macOS, grant Perry Screen Recording for screenshots and Accessibility
to read and operate apps. macOS 13 uses Electron for the screen and front
window. Capture by app name needs macOS 14 or later. The pet checks for permission
to monitor input before operating apps, including launching one. If it reports
missing permissions, enable them in System Settings → Privacy & Security.
Use **+** to add the app if it is missing, then restart Perry.
The pet runs a short-lived Swift child under the existing desktop app's
permission identity. The installer builds it before signing. A source checkout
uses Xcode Command Line Tools on first use and runs under Electron's permissions.
Developer ID builds retain the app identity across updates. Ad hoc builds can
need the permissions granted again.

Windows and Linux keep the pet's existing screenshot support. Additional native
actions are experimental and off by default. For a development checkout set
`PERRY_EXPERIMENTAL_DESKTOP=1` in the pet process only after preparing the host.

- Windows 10 2004 or later, x64, with the .NET 8 Desktop Runtime. Build with
  `dotnet publish pet/computer/windows -o pet/computer/windows/publish`.
  New launches are limited to system apps and existing windows can be activated.
- Linux needs system Python 3 with PyGObject, GTK 3 and pyatspi. X11 needs
  python-xlib, Pillow and XInput 2.1. Owner detection on X11 is best effort.
  Wayland blocks global input monitoring, so moving or typing does not pause
  control. Esc Esc works only if the compositor allows the global shortcut.
  Use the floating Stop button or stop the reply from chat on other systems.
  Wayland needs dbus-python, xdg-desktop-portal,
  PipeWire and GStreamer with pipewire, png and appsink. The compositor
  prompts per action and the owner chooses the shared source. Persistent
  portal grants and reliable targeting across compositors remain unverified.
