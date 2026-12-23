# Native browser import verification

Failure cases recorded before implementation and E2E code:

- Personal Chrome still running, profile changed during import, locked database,
  path traversal/reparse point, arbitrary source path, missing or newer schema.
- Remote/guest/foreign-origin/wrong-key request, stale identity, agent control,
  duplicate import, source deletion or mutation, unexpected category imported.
- Cancelled UAC, approval under another Windows account, helper timeout/crash,
  wrong named-pipe client, unsupported App-Bound key format or CNG key failure.
- Credentials in logs/API/model output, plaintext exports or temporary files,
  mismatched cookie domain hash, failed authentication/tag, corrupt password row.
- Destination overwritten before validation, partial categories, rollback failure,
  replacing another chat's profile or retaining old encryption keys incorrectly.
- Host termination between category replacements, interrupted rollback, retained
  backups deleted before recovery, recovery paths escaping the owned profile.
- Bundled browser unavailable, interrupted download, accidental personal Chrome
  attachment, import not surviving restart, password autofill not working.
- Unsupported extension permissions/secure preferences, misleading success,
  inaccessible dialog, lost focus, overflow, excess copy, dark-mode contrast.

Only disposable profiles and fake credentials may be used in automated E2E.
Every run must preserve a JSON report and repeatable screenshots. A real
App-Bound Windows check requires the owner to approve the native UAC prompt.
Never automate that approval or expose the owner's credential values.

## Verified on Windows

The reports in `results/` record 23 core checks, 14 existing browser regression
checks, the compact production UI, history and MV3 extension loading, production
helper scope checks, and administrator-approved App-Bound formats 1 and 3.
Autofill, sign-in persistence, credential echo redaction, corrupt-import
preservation, and automatic recovery of an interrupted replacement passed.
All credentials and source profiles were disposable. The CNG check encrypts a
fake key with the installed Windows Chrome protection key; it reads no personal
cookie or password records. No personal-profile import was performed.

## Repeat

Use Node 22.16+ (SQLite backup API), Windows .NET Framework, and a dedicated
Chrome for Testing executable. Set `PERRY_BROWSER_PATH` to that executable, or
install it in Perry's managed runtime cache first. Compile the fixture helper:

```powershell
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
$helper = Join-Path ([IO.Path]::GetTempPath()) 'PerryBrowserImportFixture.exe'
& $compiler /nologo /target:winexe /define:PERRY_IMPORT_FIXTURE /r:System.Web.Extensions.dll /r:System.Security.dll "/out:$helper" (Join-Path $PWD 'scripts\windows-browser-import.cs')
pnpm dlx tsx artifacts/native-browser-import/run.ts
pnpm dlx tsx artifacts/native-browser-import/helper-security.ts
pnpm dlx tsx artifacts/native-browser-import/categories.ts
pnpm dlx tsx artifacts/native-browser-import/app-bound.ts
$env:PERRY_APP_BOUND_FIXTURE_FLAG = '3'
pnpm dlx tsx artifacts/native-browser-import/app-bound.ts
```

Each App-Bound run requires two manual UAC approvals. Run them without another
server or browser using the fixture destination. The production helper is
compiled without `PERRY_IMPORT_FIXTURE` and rejects disposable source roots.

For UI verification, run the core fixture again, then `pnpm build`. In a separate
PowerShell terminal load only the ignored disposable fixture configuration:

```powershell
$fixture = Get-Content artifacts/native-browser-import/results/fixture.json | ConvertFrom-Json
$env:PERRY_HOME = $fixture.home
$env:PERRY_IMPORT_CHROME_ROOT = $fixture.root
$env:PERRY_IMPORT_HELPER_PATH = $fixture.helper
$env:PERRY_BROWSER_PATH = $fixture.browser
$env:DASHBOARD_KEY = $fixture.key
pnpm exec next start -p 7388
```

Then run `pnpm exec node artifacts/native-browser-import/ui.mjs`. Set
`PERRY_E2E_PLAYWRIGHT` to an installed Playwright `index.mjs` if the bundled Codex
runtime is unavailable. Screenshots cover light, dark, mobile, and completion.

## Supported scope

Perry downloads and maintains its own Chrome for Testing engine and uses a
separate profile per chat. Native import is local-owner-only and
requires an explicit category selection and replacement consent. Protected
Chrome records additionally require the Windows administrator prompt. The
browser remains private and paused afterward, and source profiles are read-only.
Unsupported encryption formats fail before replacement. An interrupted commit
keeps encrypted backups and a bounded recovery journal for the next browser start.

Extensions are opt-in and limited to compatible Manifest V3 extensions whose
public key preserves their original ID. Extension storage, browser sync, saved
cards, passkeys, and enterprise-controlled data are not migrated. On macOS, Perry
lists Chrome, Arc, Edge, Brave and Chromium profiles and copies bookmarks, cookies, saved
passwords, history and extensions. The browser's Keychain key, approved by the owner, decrypts
cookies and passwords; passwords are sealed again with the Keychain key of Perry's own browser
(Chromium Safe Storage for Chrome for Testing), which the owner also approves. When macOS refuses
the service a browser's folder, Perry.app copies the files out (see below). Linux imports web bookmarks from the listed Chromium profiles. Windows Chrome
also supports web bookmarks. These imports use the readable Bookmarks tree.
For profiles with only encrypted bookmark storage, use an HTML export.

In the Mac desktop dashboard, the owner can choose a single bookmark or
history file directly in the native open panel. Chrome and Brave support
Default and numbered profile folders. Safari supports the main profile’s
Bookmarks.plist and History.db. The browser must be closed. A nonempty
history write-ahead log or journal requires retrying after a clean quit.
The desktop app validates the selected file and returns the preview to the
local main dashboard. The service receives only the selected web entries
after confirmation. No source path is accepted from the page or the service.
This doesn't copy passwords or sessions.

On every platform, the local owner can choose one exported bookmarks HTML
file or one [Safari history JSON file](https://developer.apple.com/documentation/safariservices/importing-data-exported-from-safari)
at a time. Only HTTP(S) URLs without embedded credentials are eligible. Limits
are 16 MiB per file and normalized request, and 100,000 entries. This path
works even when macOS denies the service access to all browser profiles. It
doesn't use Perry.app, Full Disk Access, or the Keychain. Safari sessions and
iCloud Keychain passwords are unsupported.

## Bookmark and exported history failure cases

- A denied browser hides a readable one, a missing app is mistaken for missing
  permission, or an override silently falls back to a personal profile.
- A locked source, link, malformed tree, empty export, unsafe URL, oversized input,
  or unsupported schema replaces good data. HTML loads remote content.
- An unconfirmed, stale, remote, or wrong-owner request imports an export.
- Folders, URL counts, times, or repeated visits are lost, the browser rejects
  the staged files, or recovery omits bookmarks after an interruption.
- An import writes to a source, leaks URLs in an error or report, keeps files
  after closing the dialog, or changes an unselected category.

## Repeat on macOS

Set `PERRY_BROWSER_PATH` to the executable inside a dedicated Google Chrome
for Testing bundle. Set `PERRY_E2E_PLAYWRIGHT` to Playwright's `index.mjs`
if the Codex runtime is unavailable. Set `PERRY_E2E_ELECTRON_ZIP` to the
Electron 45.7.0 macOS zip for your architecture, as cached by Electron’s installer.
Run from this checkout with pnpm, Bun,
and Node 22.16 or newer.

```sh
pnpm dlx tsx artifacts/native-browser-import/pages.ts
```

The run mounts the real dialog in a headless browser, calls the local route
handlers in process, and starts a separate headless destination with mock
Keychain storage. It restricts discovery to temporary Chrome and Brave roots.
It unpacks a temporary headless Electron runtime and runs the desktop reader
on synthetic Chrome, Brave and Safari files with a simulated panel response
and process state. Playwright delivers those selections to the mounted dialog.
This exercises the actual desktop reader, conversion and replacement while
leaving the OS dialog, preload IPC and macOS privacy grant for manual verification.
Safari exports are generated in memory. It writes the result to
`results/pages.json` and removes both disposable profiles and the test home.
The denied-read case uses file permissions. It cannot establish which app
macOS attributes a read to, and no live profile or installed Perry is involved.

For a manual check, create a fresh Perry browser profile. Prepare some bookmarks
and visits in a disposable Chrome, Brave or Safari profile and quit that browser.
Open a local chat in the updated Perry.app, then Browser → Import from your
browser. If the service shows a denial, choose the browser button in the Mac
section. Confirm the native picker opens in the requested browser, choose its
bookmarks or history file and check the count. Cancel once and confirm no
replacement. Repeat, import, reopen Perry’s browser and verify the links or visits.
If macOS denies the app access, check Full Disk Access for Perry.app, restart
it, and repeat. No grant to a command-line runtime is needed.

To check the fallback, export bookmarks
as HTML from a test browser or [export only history in Safari](https://support.apple.com/guide/safari/export-browsing-data-ibrwebf10132/mac)
and unzip the archive. Quit that browser. In the local dashboard open Browser →
Import from your browser. If discovery fails, check that the message identifies
the service and offers a file. Choose the HTML or JSON, confirm the count, import,
and reopen Perry’s browser to check the links or visits. Delete the export.

## Desktop selection failure cases

- A remote page, subframe, paired desktop, or stale window invokes the chooser
  or receives a result. Cancellation or switching chats retains the previous selection.
- A picker result outside the chosen browser, a linked file or parent, another
  category, multiple files, or an unknown browser reaches a reader.
- A running browser, uncheckpointed history, malformed or oversized document,
  or a source changing during the read yields a partial replacement.
- A browser-specific epoch, bookmark root, nested folder or non-web link is
  handled incorrectly. Reading a database creates sidecars or changes its bytes.
- A blocked service read still prevents an explicit desktop selection. The
  dashboard loses the export fallback or passes the source path to the server.

## Perry.app copy-out and Mac password failure cases

Written before `mac-profile.ts`:

- The launchd service (bun) gets EPERM on a browser folder and the import gives
  up, or tells the owner to grant access to bun or node instead of Perry.app.
- Perry.app is missing or an old version without the handler: the service hangs,
  or a fixture run finds and launches the owner's installed Perry.app.
- The handler runs after main.js (lock, window, tray, a second dashboard), leaves
  a Dock icon, or keeps running after the copy.
- A manifest names a file outside the browser folders, `..` in a target, a link
  in the file, its folder or an extension folder, or a destination that is not
  a fresh, empty, private folder under Perry's home. The installed app honours
  fixture folders from its environment.
- The manifest or result is left behind, copies outlive the import, or Perry.app
  denied (Full Disk Access off) is reported as a missing profile.
- A copied database is read without its journal or WAL and loses the last commit,
  or the copy is torn because the browser ran while it was taken.
- Profile counts come from the service's denied view (all zero) rather than copies.
- Saved passwords are re-encrypted with the staging key, the source key, or a key
  Perry's browser doesn't use, so they import "successfully" but never fill.
  Perry's browser drops undecryptable rows, so success needs the browser itself.
- Redaction of imported passwords is skipped on macOS, or asks the Keychain on
  every page snapshot.
- A test reads the owner's Keychain or real browser data.
- Another program running as the owner starts Perry.app with the flag and borrows
  its Full Disk Access, or replays a request the service made earlier.

## Repeat Perry.app copy-out and Mac passwords

Uses only temporary folders, a throwaway Electron bundle built from the cached
Electron 45.7.0 zip, a throwaway source Safe Storage password and Chrome for
Testing with `--use-mock-keychain` (Perry's browser's Keychain item is replaced by
Chromium's fixed mock password through `PERRY_IMPORT_KEYCHAIN_FIXTURE`).

```sh
PERRY_BROWSER_PATH=".../Google Chrome for Testing" PERRY_E2E_ELECTRON_ZIP=.../electron-v45.7.0-darwin-arm64.zip \
  pnpm dlx tsx artifacts/native-browser-import/mac-profile.ts
```

It writes `results/mac-profile.json`. `open` drives the bundle through LaunchServices
for real, so the copy-out runs exactly as it would from the service; what it can't
show is macOS attributing Full Disk Access to Perry.app, which needs the manual check.
