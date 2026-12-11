# Updating Perry with one click

Updating Perry from the dashboard, the desktop app's Settings and the pet used
to take a check, then a download, then an install or a reload, and its progress
lived in a tooltip or a toast that went away while Perry restarted. Now it is
one click, in all three places:

- **One click.** `updates:start` (`convex/updates.ts`) looks for an update unless
  one was found a minute ago, fetches it, and hands the install over, to run as
  soon as Perry's current work is done. The server does every step, so a page
  closed partway changes nothing. The page that asked reloads by itself once the
  new version answers (`components/dashboard/updates.tsx`).
- **A quiet sidebar.** The update button beside the account row gets a small dot
  when an update is out, and nothing else: no banner, no card. While updating it
  is a spinner, and its tooltip says what is going on. A failure makes the dot
  red, says what went wrong, and offers Try again.
- **Restarting is not an outage.** While Perry restarts for an update the page
  says "Updating Perry…" (a bar above the page, and in a chat's composer), never
  "Offline", and reloads when Perry answers as the new version.
- **Settings → General → Updates** says the same, in the same words
  (`lib/update-text.ts`), keeps "Install overnight" and the technical details of
  a failure, and shows **the desktop app's version** under it: its number, or
  "Development build" from a checkout. A plain browser shows nothing there.
- **The pet** offers the same one click, and says the same things in his panel.

Where the update stands is kept once per page (`components/dashboard/update-run.ts`),
so the sidebar's button, Settings and the pet agree. It is also kept in
`sessionStorage`, so a page reloaded while Perry is away still knows an update
is why.

## Prepare

The check needs a Perry to update: a git checkout with a local origin, and two
production builds of it, the old one it runs and the new one it is updated to
(they differ in the build id that tells a tab it is old, which is all the update
changes here). It touches nothing of the owner's Perry: a temporary home, a spare
port, and a stand-in for `perry run` (below).

```bash
W=/tmp/perry-update-e2e
git init --bare $W/origin.git
git push $W/origin.git HEAD:refs/heads/main
git rev-parse HEAD > $W/base
git clone $W/origin.git $W/checkout && cd $W/checkout
pnpm install --frozen-lockfile
pnpm build && cp -R .next $W/next-A            # the old version
pnpm build && mv .next $W/next-B               # the new one
cp -R $W/next-A .next && touch $W/READY
```

## Run

```bash
PERRY_UPDATE_E2E_DIR=/tmp/perry-update-e2e PERRY_E2E_BROWSER=<path to Chrome> \
  bun artifacts/update-one-click/run.ts artifacts/update-one-click
```

Every run starts from the base commit with the old build in place, serves it with
`next start`, and drives it in headless Chrome (`../browser.ts`), a window for the
dashboard and another for the pet (`/pet`). It writes the screenshots below,
`update-one-click.mp4` (what the dashboard's page showed, long waits shortened to
three seconds) and `result.json`, 27 checks. All pass.

What is real: the production build, the server and its restart, `git fetch` and
`git merge --ff-only` of a new commit on the origin, the browser, every click.
What stands in: **`perry run`** is this script (the server finds its pid in
`PERRY_SUPERVISOR`). It does what `selfUpdate` in `scripts/perry.ts` does: it takes
`update-request.json`, stops the dashboard, moves the checkout to the new commit,
puts the new build in place, writes `update-result.json`, and starts the dashboard
again. It makes no `pnpm install` and no build of its own (the new build was made
in Prepare), and stays down twelve seconds so the restart can be looked at. A
failed update is the same with a failing result. The git fetch is slowed to nine
seconds once, so that "downloading" lasts long enough to photograph.

## How it looks

Each shot is the whole page (the sidebar's button and Settings → Updates), the
sidebar's button enlarged with its tooltip (`-button`), and for some, the pet (`-pet`).

| State | Page | Button |
| --- | --- | --- |
| **Up to date**: no dot | ![](01-up-to-date.png) | ![](01-up-to-date-button.png) |
| **Update available**: a dot, and Update now in Settings | ![](02-update-available.png) | ![](02-update-available-button.png) |
| **Downloading**: after one click | ![](03-downloading.png) | ![](03-downloading-button.png) |
| **Waiting to install**: Perry is busy | ![](04-waiting-to-install.png) | ![](04-waiting-to-install-button.png) |
| **Installing** | ![](05-installing.png) | ![](05-installing-button.png) |
| **Restarting**: "Updating Perry…", not offline | ![](06-restarting.png) | ![](06-restarting-button.png) |
| **Reloaded on the new version** | ![](07-reloaded-on-new-version.png) | ![](07-reloaded-on-new-version-button.png) |
| **Failed**: what went wrong, and Try again | ![](08-failed-try-again.png) | ![](08-failed-try-again-button.png) |
| Its technical details | ![](08b-failed-technical-details.png) | |
| After Try again, from the pet | ![](09-after-try-again.png) | ![](09-after-try-again-button.png) |
| From Settings' own button | ![](09b-settings-button-installing.png) | ![](09b-settings-button-installing-button.png) |

The desktop app's version in Settings → General (the app's preload marks it on
`<html>`; the check marks it the same way as the page starts):

| | |
| --- | --- |
| In the app | ![](10-desktop-app-version.png) |
| From a checkout | ![](10b-desktop-app-development.png) |
| In a plain browser: nothing | ![](10c-plain-browser-no-version.png) |

The pet, with his panel open:

| Update available | Installing | Open on the old version | Failed |
| --- | --- | --- | --- |
| ![](02-update-available-pet.png) | ![](05-installing-pet.png) | ![](07b-pet-on-the-old-version-pet.png) | ![](08-failed-try-again-pet.png) |

The video: [update-one-click.mp4](update-one-click.mp4).

## How it could fail

Written before the checks; each is one in `result.json`, unless marked.

- **The dot is not the only sign.** A banner or a card appears with the update
  (`availableShowsDot`, `availableHasNoBannerOrCard`, `upToDateHasNoDot`).
- **One click is not one.** The sidebar's button, Settings' or the pet's must by
  itself check, fetch and install (`oneClickStartsDownloading`, `settingsButtonUpdates`,
  `petTryAgainUpdates`, `headCommitMoved`).
- **Perry's work is cut off.** With the owner talking to the pet, the update waits
  and says so, and begins when that ends (`waitsWhileBusy`).
- **Restarting looks like an outage.** The page says "Offline" while Perry is
  away for the update (`restartSaysUpdatingNotOffline`, `restartHasNoOfflineBanner`).
- **The page stays on the old version.** It reloads by itself when the new one
  answers (`pageReloadedItself`, `reloadedOnNewVersion`), and when the build is the
  same, on the result alone (`petReloadedOnTheResult`).
- **A failure is silent, or says nothing.** It says what went wrong, offers Try
  again, and keeps the details (`failureSaysWhatWentWrong`, `failureOffersTryAgain`,
  `petOffersTryAgain`).
- **A failure outlives its update.** One window's failure must not stay once
  another's retry worked, or come back for a newer update (`tryAgainWorks`,
  and the third update, `settingsButtonUpdates`). Found by this check, fixed in
  `updateState`.
- **The pet is worded differently.** `petOffersTheSameOneClick`, `petOffersReloadOnOldBuild`.
- **The app's version shows where it should not**, or not where it should
  (`desktopVersionShown`, `developmentBuildShown`, `plainBrowserShowsNoVersion`).
  The preload itself is not run here: it needs Electron, and the check marks the page
  as the preload does. Its change is one synchronous question to the main window
  (`desktop:version`, `pet/desktop/window.js`), answered for that window's own page only.
- **A leak in a page open for days.** Not measured here. Every timer and listener is
  torn down in the code: the give-up timer in `useUpdates`, the store's listener in
  `update-run.ts` (one record, replaced each time), the progress toast on unmount.
- **A page error** during all of it (`pageErrors`).
- **The owner's Perry is touched.** Not by this check: it runs from a temporary
  home on a spare port, and deletes it (`tempHomeRemoved`).

Left as they were: the phone app's own update buttons (`updates:check` and
`updates:update`, which a phone may still call), and `updates:download`.
