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
engine (Settings → Engines, **Install**) and signs in to it. When the app opens
and Perry isn't running, it starts him.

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
Windows and in the AppImage, a newer app downloads in the background and goes
in when you quit Perry, or at once with **Restart to update** in Perry's menu.
On a Mac (until the app is signed: macOS updates only a signed app) and from
the deb (which needs your password to install), the menu offers **Download
Perry …** instead, which opens the release to download it from.

Opened again, a newer app carries a newer Perry, and moves him onto it by
itself with the same **Updating Perry** checklist: the Perry before stops,
`~/.perry/runtime/current` points at the new release (the one before is kept),
and his service is written for it. His settings and data don't change. It never
moves him onto an older release than the one he runs, so a Perry the perry
command updated further stays as he is. Settings → General → Updates on the
dashboard updates him too, from the same releases.

`perry pet`, which runs the same app from source, works as before.

The installers are **not signed** with a paid certificate, so macOS and Windows
ask you to confirm the first run. Only open one you downloaded from this
repository's own workflow runs, or built yourself.

## Get an installer

In GitHub, open **Actions → Desktop installers**, pick a run, and download the
artifact for your system (kept for 14 days; you need to be signed in). It is a
zip with the installer in it. **Run workflow** on that page builds a fresh one.
To share an installer, take one from a run on `main`, or from the nightly
pre-release: it carries Perry from that commit, and a pull request's run carries
him from that pull request.

| System | File |
|---|---|
| Mac with Apple Silicon | `Perry-mac-arm64.dmg` |
| Mac with Intel | `Perry-mac-x64.dmg` |
| Windows (x64) | `Perry-win-x64.exe` |
| Linux, any distribution (x64) | `Perry-linux-x86_64.AppImage` |
| Debian, Ubuntu (x64) | `Perry-linux-amd64.deb` |

## macOS

**Perry needs macOS 13 (Ventura) or later.** Electron, which the app is made
with, needs it too, so on an older Mac macOS itself refuses to open the app.

**On an Intel Mac, Perry cannot transcribe on the computer itself**: ONNX
Runtime, which runs Whisper, no longer ships an Intel Mac library. Talking to
him fails with an error there, and meeting notes need the cloud transcription
option. `perry pet` from source has the same limit.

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

## Windows

Run the `.exe`. When SmartScreen says **Windows protected your PC**, choose
**More info → Run anyway**. It installs for your account only, with no
administrator prompt, and starts Perry. Uninstall it from **Settings → Apps**.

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

On Linux, a tray icon on GNOME needs the AppIndicator extension.

## Connecting it

**On Perry's own computer** there is nothing to enter. The app reads the
dashboard key from the checkout `perry setup` set up, which the `perry` command
in `~/.perry/bin` names. It only reads it.

**On another computer** it asks to pair: on Perry's computer open Settings →
Devices → **Pair a phone or computer**, then enter the address and code it
shows. Perry's computer has to be reachable from the other one (Tailscale or
the same network). Removing the device there signs the app out.

## Build it yourself

On the system you are building for, with Node.js 22.13 or newer and pnpm:

```bash
pnpm install --dir pet/installer --frozen-lockfile
pnpm --dir pet/installer run dist     # installers in pet/installer/dist/out
pnpm --dir pet/installer run smoke    # the packaged app loads its native libraries
```

A Mac builds both processors (`run dist --arm64` for one). A deb needs `ar`
(package `binutils`).

`pet/installer` has its own lockfile, so `perry pet` installs none of it. It
uses [electron-builder](https://www.electron.build): one tool for all five
formats, ad hoc Mac signing without a certificate, and signing and notarisation
switched on by configuration. The native libraries (`uiohook-napi`, ONNX Runtime,
sharp) are Node-API builds that need no compiling against Electron; they are
unpacked from `app.asar` so the system can load them.

## Signing and notarisation, later

None of this is set up. The workflow needs no secrets today.

**Keep secrets away from pull requests.** The workflow runs on pull requests
with `CSC_FOR_PULL_REQUEST: 'true'`, harmless only while there is no
certificate. Before adding one, remove that line, and give the secrets only to a
job that runs on `workflow_dispatch` or `main`, in a protected GitHub
environment. Pull request builds then stay unsigned (on a Mac, without even the
ad hoc signature: skip the `smoke` step there).

### macOS

1. Join the Apple Developer Program ($99 a year).
2. Create a **Developer ID Application** certificate (Xcode → Settings →
   Accounts → Manage Certificates), and export it with its key from Keychain
   Access as a `.p12` with a password.
3. In App Store Connect → Users and Access → Integrations, create a team API key
   with the Developer role. Download the `.p8` (offered once), and note the Key
   ID and Issuer ID.
4. Add these repository secrets:

   | Secret | Value |
   |---|---|
   | `CSC_LINK` | the `.p12`, base64 (`base64 -i cert.p12`) |
   | `CSC_KEY_PASSWORD` | its password |
   | `APPLE_API_KEY_P8` | the contents of the `.p8` |
   | `APPLE_API_KEY_ID` | the Key ID |
   | `APPLE_API_ISSUER` | the Issuer ID |

5. In the workflow, for the Mac job: write `APPLE_API_KEY_P8` to a file in
   `$RUNNER_TEMP`, and set `APPLE_API_KEY` to that file's path along with the
   other four.
6. Add `pet/installer/entitlements.mac.plist`:

   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0"><dict>
     <key>com.apple.security.cs.allow-jit</key><true/>
     <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
     <key>com.apple.security.cs.disable-library-validation</key><true/>
     <key>com.apple.security.device.audio-input</key><true/>
   </dict></plist>
   ```

7. In `mac` in `pet/installer/build.mjs`: remove `identity: "-"` and
   `notarize: false` (electron-builder then finds the certificate and notarises
   when the `APPLE_API_*` variables are set), set `hardenedRuntime: true`, and
   set `entitlements` and `entitlementsInherit` to the plist's path.
8. Check a downloaded build: `spctl -a -vv /Applications/Perry.app` says
   `source=Notarized Developer ID`. Try talking to him and meeting notes, which
   load native libraries under the hardened runtime.

### Windows

Certificate keys for code signing now live in hardware or a cloud service, so
the simplest route is Azure's Artifact Signing (formerly Trusted Signing;
check who is eligible before paying).

1. Create the signing account, verify your identity, create a certificate
   profile, and an app registration with the signer role on it.
2. Add these repository secrets: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`,
   `AZURE_CLIENT_SECRET`, and pass them to the Windows job's build step.
3. In `win` in `build.mjs`, add:

   ```js
   azureSignOptions: {
     publisherName: "<the name on the certificate>",
     endpoint: "<the account's endpoint, e.g. https://eus.codesigning.azure.net>",
     codeSigningAccountName: "<account>",
     certificateProfileName: "<profile>",
   },
   ```

A certificate you already hold as an exportable `.pfx` works with just the
secrets `WIN_CSC_LINK` (base64) and `WIN_CSC_KEY_PASSWORD`. A newly signed app
can still show SmartScreen until its publisher has built up reputation.

### Linux

Neither format is signed here, and neither system asks. Publishing an apt
repository, which would need a GPG key, is a separate piece of work.
