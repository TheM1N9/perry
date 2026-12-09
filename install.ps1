# Perry installer for Windows. The same line works in Command Prompt and in PowerShell:
#
#   powershell -c "irm https://raw.githubusercontent.com/TheM1N9/perry/main/install.ps1 | iex"
#
# It runs in a PowerShell of its own, so when it is done, open a new terminal for the perry command.
#
# It installs Perry prebuilt: the release for this computer (the dashboard, its
# server, the runner and the perry command, with a Node.js of their own), from
# GitHub, checked against its SHA-256, into ~\.perry\runtime\versions\<version>,
# with ~\.perry\runtime\current linking to it and the perry command in
# ~\.perry\bin. Nothing is compiled and nothing else is installed. PERRY_CHANNEL
# picks the release: nightly (the default, built from main) or stable. Then it
# runs `perry setup`, which sets up a Telegram bot if you want one, asks which engine Perry thinks with (Codex,
# Claude Code, Grok Build or Antigravity: it never picks one for you) and
# offers to install and sign in to it, keeps your data in ~\.perry, starts
# Perry in the background and opens the dashboard. Safe to run again: it
# installs the newest release and starts Perry on it, keeping the one before.
#
# From source instead, a checkout of Perry that you can change (PERRY_SOURCE=1):
# it uses the Git, Node.js, pnpm and Bun you already have, wherever they are
# installed, and installs only what is missing. A Node older than Perry needs
# is not upgraded behind your back: it says so and stops. Then it gets Perry
# into ~\perry, installs its packages, and runs perry setup the same way. A
# checkout from an earlier run is updated from source, and PERRY_DIR, PERRY_REPO
# and PERRY_BRANCH, which change where it goes and what it fetches, mean from
# source too. PERRY_ENGINE (codex, claude, cursor or another engine INSTALL.md lists) chooses the
# default engine without asking, for an install with no one to answer:
#
#   powershell -c "Set-Item Env:PERRY_ENGINE claude; irm https://raw.githubusercontent.com/TheM1N9/perry/main/install.ps1 | iex"
#
# The dashboard listens on this computer alone unless you let your phone and
# other computers in; perry setup asks. PERRY_LAN=1 lets them in without
# asking, PERRY_LAN=0 keeps it to this computer, and with no one to ask it
# stays on this computer. PERRY_HOST=0.0.0.0 in Perry's .env.local turns it on
# later.
#
# PERRY_NO_SETUP=1 stops after installing, with the perry command linked.
#
# Just the desktop pet, on another computer, for the Perry on your main one
# (its Settings → Desktop pet → Add a computer shows this line, with its own
# address and a pairing code):
#
#   powershell -c "Set-Item Env:PERRY_PET 'http://192.168.1.20:7377 ABCD-EFGH'; irm https://raw.githubusercontent.com/TheM1N9/perry/main/install.ps1 | iex"
#
# That needs only Git, Node.js and pnpm, gets only the pet's folder of Perry
# into ~\perry-pet, installs Electron there, and pairs it (pet\connect.js).
# The Perry it pairs with must let other computers in (PERRY_HOST=0.0.0.0).

& {
  $ErrorActionPreference = 'Stop'
  $repo = if ($env:PERRY_REPO) { $env:PERRY_REPO } else { 'https://github.com/TheM1N9/perry.git' }
  $branch = if ($env:PERRY_BRANCH) { $env:PERRY_BRANCH } else { 'main' }
  $pet = if ($env:PERRY_PET) { $env:PERRY_PET.Trim() -split '\s+' } else { $null }
  $dir = if ($env:PERRY_DIR) { $env:PERRY_DIR } elseif ($pet) { Join-Path $HOME 'perry-pet' } else { Join-Path $HOME 'perry' }

  function Ok($text) { Write-Host "  $text" -ForegroundColor Green }
  $tools = [System.Collections.Generic.List[string]]::new()
  function Found($text) { $tools.Add($text) }
  function Added($text) { $tools.Add("$text (new)") }
  # npm puts a .ps1 beside each command it installs (npm itself, pnpm, a Bun from npm), and PowerShell runs that one
  # first, which Windows' default execution policy refuses. These run the .cmd or .exe beside it, which any policy runs.
  function Native($name) { Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | Where-Object { $_.Extension } | Select-Object -First 1 }
  function npm { & (Native npm) @args }
  # The pinned pnpm in ~\.perry\npm, when Use-PinnedPnpm needs one; otherwise yours.
  $pinned = @{ pnpm = $null }
  function pnpm { & $(if ($pinned.pnpm) { $pinned.pnpm } else { Native pnpm }) @args }
  function bun { & (Native bun) @args }
  function Has($name) { [bool](Native $name) }
  function Show-Step($what, [scriptblock]$work) {
    $ErrorActionPreference = 'Continue'
    Write-Host "  $what..." -ForegroundColor DarkGray
    & $work
    Check $what
  }
  # This session's PATH, then the saved ones (a tool installed a moment ago, or since this window opened), then
  # where tools you already have usually live: nvm-windows, Volta, Scoop, npm's global folder, Bun and winget.
  # Appended in that order, so a tool already on your PATH always wins.
  # iex runs this in your own PowerShell window, so its PATH is only ever added to, never reordered or trimmed.
  function Refresh-Path {
    $path = @($env:Path -split ';' | Where-Object { $_ })
    $seen = @{}
    foreach ($dir in $path) { $seen[$dir.TrimEnd('\').ToLower()] = $true }
    $candidates = @(([Environment]::GetEnvironmentVariable('Path', 'Machine')) -split ';') + @(([Environment]::GetEnvironmentVariable('Path', 'User')) -split ';') + @(
      $env:NVM_SYMLINK, (Join-Path $env:LOCALAPPDATA 'Volta\bin'), (Join-Path $HOME 'scoop\shims'), (Join-Path $env:APPDATA 'npm'),
      (Join-Path $HOME '.bun\bin'), (Join-Path $env:LOCALAPPDATA 'pnpm'), (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links'),
      (Join-Path $env:ProgramFiles 'nodejs'), (Join-Path $env:ProgramFiles 'Git\cmd'))
    foreach ($dir in $candidates) {
      if (-not $dir) { continue }
      $key = $dir.TrimEnd('\').ToLower()
      if ($seen[$key] -or -not (Test-Path -LiteralPath $dir)) { continue }
      $path += $dir
      $seen[$key] = $true
    }
    $env:Path = $path -join ';'
  }
  function Check($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (exit $LASTEXITCODE)." } }
  # Not named Winget: PowerShell's names ignore case, so a function by that name is what `winget` inside it would call.
  function FromWinget($id, $what) {
    if (-not (Has winget)) { throw "$what is not installed, and winget is not here to install it. Install $what, then run this again." }
    Show-Step "installing $what" { winget install --id $id -e --source winget --accept-package-agreements --accept-source-agreements --silent }
    Refresh-Path
  }
  function NodeVersionOk {
    if (-not (Has node)) { return $false }
    $v = (node -p "process.versions.node") -split '\.'
    # The first with full-text search in its SQLite; no 23 has it.
    return ([int]$v[0] -gt 23) -or ([int]$v[0] -eq 22 -and [int]$v[1] -ge 16)
  }

  # The pnpm Perry's lockfiles are written with: packageManager in the folder's package.json. Asked from inside that
  # folder, Corepack and pnpm 10 switch to it themselves; asked from anywhere else, Corepack fetches its own newest
  # pnpm instead (a fresh install once got pnpm 12 that way). With no pnpm, the pinned one is installed like any other
  # tool; a pnpm that still answers otherwise gets the pinned one in ~\.perry\npm, used for the rest of this script
  # while yours stays the one your terminal runs.
  function Use-PinnedPnpm($folder) {
    $ErrorActionPreference = 'Continue'
    $want = (Get-Content -Raw -LiteralPath (Join-Path $folder 'package.json') | ConvertFrom-Json).packageManager -replace '^pnpm@', ''
    if (-not $want) { throw "Could not read the pnpm version in $folder\package.json." }
    # Corepack asks before it downloads; with its output held back, nobody would see the question.
    $prompt = $env:COREPACK_ENABLE_DOWNLOAD_PROMPT
    $env:COREPACK_ENABLE_DOWNLOAD_PROMPT = '0'
    Push-Location -LiteralPath $folder
    try {
      $have = if (Has pnpm) { "$(pnpm --version 2>$null)".Trim() }
      if ($have -eq $want) { Ok "pnpm $have"; return }
      if (-not (Has pnpm)) {
        Show-Step "installing pnpm $want" { npm install -g "pnpm@$want" }; Refresh-Path
        Ok "pnpm $want (new)"; return
      }
      $own = Join-Path $HOME '.perry\npm'
      $pinned.pnpm = Join-Path $own 'pnpm.cmd'
      $have = if (Test-Path -LiteralPath $pinned.pnpm) { "$(pnpm --version 2>$null)".Trim() }
      if ($have -ne $want) { Show-Step "installing pnpm $want" { npm install -g --prefix $own "pnpm@$want" } }
      Ok "pnpm $want, Perry's own"
    } finally {
      Pop-Location
      $env:COREPACK_ENABLE_DOWNLOAD_PROMPT = $prompt
    }
  }

  # --- Perry prebuilt: a release of the perry command -----------------------------------------------------
  function Install-Release {
    Write-Host "`nInstalling Perry" -ForegroundColor White
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ($arch -ne 'AMD64') { throw "There is no Perry release for Windows on $arch yet. Install from source instead: set PERRY_SOURCE=1 and run this again." }
    $file = 'perry-win32-x64.zip'
    $channel = if ($env:PERRY_CHANNEL) { $env:PERRY_CHANNEL } else { 'nightly' }
    $releases = if ($env:PERRY_RELEASES) { $env:PERRY_RELEASES } else { 'https://github.com/TheM1N9/perry/releases' }
    $home_ = if ($env:PERRY_HOME) { $env:PERRY_HOME } else { Join-Path $HOME '.perry' }
    # Unpacked beside where it goes, never in TEMP: Windows PowerShell moves a folder only within one drive.
    $tmp = Join-Path $home_ "runtime\.install-$([guid]::NewGuid().ToString('N'))"
    $stopped = $false
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
      $archive = Join-Path $tmp $file
      $sums = Join-Path $tmp 'sums'
      if ($env:PERRY_ARCHIVE) {
        # A release archive on this computer (Perry's own tests), with its <archive>.sha256 when there is one.
        Copy-Item -LiteralPath $env:PERRY_ARCHIVE -Destination $archive
        if (Test-Path -LiteralPath "$($env:PERRY_ARCHIVE).sha256") { Copy-Item -LiteralPath "$($env:PERRY_ARCHIVE).sha256" -Destination $sums }
      } else {
        $base = switch ($channel) { 'nightly' { "$releases/download/nightly" } 'stable' { "$releases/latest/download" } default { throw "PERRY_CHANNEL is nightly or stable, not $channel." } }
        Write-Host "  downloading Perry ($channel, win32-x64)..." -ForegroundColor DarkGray
        $ProgressPreference = 'SilentlyContinue'
        # GitHub takes TLS 1.2 or newer, which Windows PowerShell 5.1 may not offer unasked.
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile $archive
        Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS" -OutFile $sums
      }
      if (Test-Path -LiteralPath $sums) {
        $want = Get-Content -LiteralPath $sums | ForEach-Object { $parts = $_ -split '\s+', 2; if ($parts.Count -eq 2 -and $parts[1].TrimStart('*') -eq $file) { $parts[0] } } | Select-Object -First 1
        if (-not $want) { throw "Perry's checksums do not list $file." }
        if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne $want.ToUpper()) { throw 'The Perry download did not match its checksum. Run this again; if it happens again, tell us.' }
      } elseif (-not $env:PERRY_ARCHIVE) { throw "Perry's checksums did not download." }
      $unpacked = Join-Path $tmp 'x'
      New-Item -ItemType Directory -Force -Path $unpacked | Out-Null
      # Windows' own tar unpacks a zip much faster than Expand-Archive, which is the fallback.
      $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
      if (Test-Path -LiteralPath $tar) { & $tar -xf $archive -C $unpacked; Check "Unpacking $file" }
      else { Expand-Archive -LiteralPath $archive -DestinationPath $unpacked }
      $release = Join-Path $unpacked 'perry'
      if (-not (Test-Path -LiteralPath (Join-Path $release 'bin\perry.cmd'))) { throw "$file is not a release of Perry." }
      $version = (Get-Content -Raw -LiteralPath (Join-Path $release 'perry-artifact.json') | ConvertFrom-Json).version
      if (-not $version -or $version -notmatch '^[A-Za-z0-9._+-]+$') { throw "$file names no version Perry can use." }

      $versions = Join-Path $home_ 'runtime\versions'
      $current = Join-Path $home_ 'runtime\current'
      $bin = Join-Path $home_ 'bin'
      New-Item -ItemType Directory -Force -Path $versions, $bin | Out-Null
      $target = Join-Path $versions $version
      $previous = if (Test-Path -LiteralPath $current) { (Get-Item -LiteralPath $current).Target | Select-Object -First 1 } else { $null }
      if (Test-Path -LiteralPath (Join-Path $target 'bin\perry.cmd')) { Ok "Perry $version, here already" }
      else {
        # Moved in whole, or not at all: a version folder is always a complete release.
        foreach ($old in "$target.partial", $target) { if (Test-Path -LiteralPath $old) { Remove-Item -Recurse -Force -LiteralPath $old } }
        Move-Item -LiteralPath $release -Destination "$target.partial"
        Move-Item -LiteralPath "$target.partial" -Destination $target
        Ok "Perry $version"
      }
      # The release running now stops before the new one takes over; perry setup starts Perry again, on the new one.
      if ($previous -and $previous -ne $target -and (Test-Path -LiteralPath (Join-Path $current 'bin\perry.cmd'))) {
        Write-Host "  stopping Perry $(Split-Path -Leaf $previous)..." -ForegroundColor DarkGray
        & cmd /d /c "`"$(Join-Path $current 'bin\perry.cmd')`" stop >nul 2>&1"
        # Started again on the new release, if it was set up (and so had a service to stop).
        $settings = Join-Path $home_ 'settings.env'
        $stopped = (Test-Path -LiteralPath $settings) -and [bool](Select-String -Quiet -Pattern '^DASHBOARD_KEY=.' -LiteralPath $settings)
      }
      # A junction, which needs no administrator; rmdir takes the junction away and leaves what it pointed at.
      if (Test-Path -LiteralPath $current) { & cmd /d /c "rmdir `"$current`""; Check "Replacing $current" }
      New-Item -ItemType Junction -Path $current -Target $target | Out-Null
      # The perry command on PATH hands over to the release in use (the same as perry setup writes), named from the
      # launcher's own folder, so a name of yours with letters outside ASCII reaches cmd as it is.
      Set-Content -LiteralPath (Join-Path $bin 'perry.cmd') -Encoding Ascii -Value "@echo off`r`nsetlocal`r`nrem Perry's command. Written by install.ps1; runs ..\runtime\current.`r`ncall `"%~dp0..\runtime\current\bin\perry.cmd`" %*"
      # The release in use and the one before it are kept, to go back to; older ones go. The same release again changes
      # nothing, so the one kept from before stays.
      if ($previous -ne $target) { Get-ChildItem -LiteralPath $versions -Directory | Where-Object { $_.FullName -ne $target -and $_.FullName -ne $previous } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue }
      # ~\.perry\bin on your own PATH, read and written raw so its %VARIABLES% stay as they are (as perry setup does).
      $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
      $path = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      $kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
      if (-not (($path -split ';') -contains $bin)) { $key.SetValue('Path', $(if ($path) { $path.TrimEnd(';') + ';' + $bin } else { $bin }), $kind) }
      $key.Close()
      [Environment]::SetEnvironmentVariable('PERRY_PATH_CHANGED', '1', 'User'); [Environment]::SetEnvironmentVariable('PERRY_PATH_CHANGED', $null, 'User')
      if (-not (($env:Path -split ';') -contains $bin)) { $env:Path = "$env:Path;$bin" }
    } finally {
      Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
    }

    $perry = Join-Path $bin 'perry.cmd'
    # An update without setup: the Perry it stopped starts again, on the new release.
    if ($env:PERRY_NO_SETUP -eq '1' -and $stopped) { & $perry start; Check 'perry start' }
    elseif ($env:PERRY_NO_SETUP -eq '1') { Write-Host "`n  Installed. Run 'perry setup' to finish." -ForegroundColor Green }
    else { & $perry setup; Check 'perry setup' }
    # Optional install count: off unless PERRY_TELEMETRY_ENABLED=1; PERRY_TELEMETRY_DISABLED=1 overrides.
    & (Join-Path $current 'node\node.exe') (Join-Path $current 'scripts\telemetry.mjs') 'Installation completed'
  }

  # Windows PowerShell reads what pnpm, Bun and Codex print in the old console code page, which garbles
  # their box drawing and symbols. UTF-8 while this runs; your window's own setting comes back after.
  $encoding = [Console]::OutputEncoding
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  try {
    # From source when asked, for the pet, for a checkout an earlier run made, or when told where to fetch it from.
    if (-not $pet -and $env:PERRY_SOURCE -ne '1' -and -not $env:PERRY_DIR -and -not $env:PERRY_REPO -and -not $env:PERRY_BRANCH -and -not (Test-Path (Join-Path $HOME 'perry\.git'))) {
      Install-Release
      return
    }
    Write-Host "`nInstalling Perry$(if ($pet) { "'s desktop pet" })" -ForegroundColor White
    if ($pet -and $pet.Count -ne 2) { throw "PERRY_PET is Perry's address and a pairing code, as its Settings → Desktop pet → Add a computer shows them." }
    Write-Host '  checking prerequisites...' -ForegroundColor DarkGray
    Refresh-Path
    if (Has git) { Found "git $((git --version) -replace 'git version ', '')" }
    else { FromWinget 'Git.Git' 'Git'; Added "git $((git --version) -replace 'git version ', '')" }
    if (NodeVersionOk) { Found "node $(node --version)" }
    elseif (Has node) {
      # Your Node is yours: Perry does not upgrade it behind your back.
      throw "Perry needs Node.js 22.16 or newer (not 23), and this machine has $(node --version). Update it (winget upgrade OpenJS.NodeJS.LTS, or your version manager), then run this again."
    } else {
      FromWinget 'OpenJS.NodeJS.LTS' 'Node.js'
      if (-not (NodeVersionOk)) { throw 'Node.js did not install. Install Node.js 22.16 or newer (not 23), then run this again.' }
      Added "node $(node --version)"
    }
    # The pet alone needs neither: Perry thinks and works on its own computer.
    if (-not $pet) {
      if (Has bun) { Found "bun $(bun --version)" }
      else { Show-Step 'installing Bun' { powershell -NoProfile -ExecutionPolicy Bypass -Command "irm bun.sh/install.ps1 | iex" }; Refresh-Path; Added "bun $(bun --version)" }
      # No engine here: perry setup asks which one Perry should think with, and installs that one.
    }
    Ok ($tools -join ', ')

    if ($pet) {
      # Only pet\ of Perry's files (and the few at the top), and only their latest version: the pet is all this computer runs.
      if (Test-Path (Join-Path $dir '.git')) {
        Show-Step 'updating the pet' { git -C $dir pull --progress --ff-only }
      } elseif ((Test-Path $dir) -and (Get-ChildItem -Force $dir | Select-Object -First 1)) {
        throw "$dir exists and is not the pet's folder. Move it, or set PERRY_DIR to another folder."
      } else {
        Show-Step 'downloading the pet' { git clone --progress --depth 1 --filter=blob:none --sparse --branch $branch $repo $dir }
        Show-Step 'picking out his folder' { git -C $dir sparse-checkout set pet }
      }
      $petDir = Join-Path $dir 'pet'
      Use-PinnedPnpm $petDir
      Push-Location -LiteralPath $petDir
      try { Show-Step 'installing pet dependencies (Electron and ONNX Runtime)' { pnpm install --frozen-lockfile } }
      finally { Pop-Location }
      Ok "the pet in $dir"
      node (Join-Path $dir 'pet\connect.js') $pet[0] $pet[1]; Check 'Pairing'
      return
    }

    if (Test-Path (Join-Path $dir '.git')) {
      Show-Step 'updating Perry' { git -C $dir pull --progress --ff-only }
    } elseif ((Test-Path $dir) -and (Get-ChildItem -Force $dir | Select-Object -First 1)) {
      throw "$dir exists and is not a Perry checkout. Move it, or set PERRY_DIR to another folder."
    } else {
      Show-Step 'downloading Perry' { git clone --progress --branch $branch $repo $dir }
    }
    Use-PinnedPnpm $dir
    Push-Location $dir
    try {
      Show-Step 'installing Perry dependencies' { pnpm install --frozen-lockfile }
      Ok "Perry in $dir"
      if ($env:PERRY_NO_SETUP -eq '1') {
        bun --cwd $dir (Join-Path $dir 'scripts\perry.ts') link; Check 'Linking perry'
        # Linking saved ~\.perry\bin to your PATH; this window gets it too, so perry works here now.
        Refresh-Path
        Write-Host "`n  Installed. Run 'perry setup' to finish." -ForegroundColor Green
      } else {
        bun --cwd $dir (Join-Path $dir 'scripts\perry.ts') setup; Check 'perry setup'
        Refresh-Path
      }
      # Optional install count: off unless PERRY_TELEMETRY_ENABLED=1; PERRY_TELEMETRY_DISABLED=1 overrides.
      bun --cwd $dir (Join-Path $dir 'scripts\telemetry.ts') 'Installation completed'
    } finally { Pop-Location }
  } catch {
    Write-Host "`n  $($_.Exception.Message)" -ForegroundColor Red
    Write-Host '  Fix that, then run the installer again; it picks up where it stopped.' -ForegroundColor DarkGray
  } finally {
    [Console]::OutputEncoding = $encoding
  }
}
