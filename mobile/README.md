# Perry for iPhone and Android

An Expo (React Native) app that talks to the Perry on your computer. It has its
own lockfile, as `site/`, `pet/` and `film/` do, and uses only Expo SDK modules
(and `react-native-webview`), so it runs in Expo Go during development.

## Run it in Expo Go

You need Expo Go from the App Store or Play Store (SDK 58), and the phone on
the same network as this computer.

```bash
pnpm install                       # at the repository root: the backend's types
pnpm --dir mobile install
pnpm --dir mobile exec expo login  # an iPhone only opens projects of the account Expo Go is signed in to
pnpm --dir mobile start            # scan the QR code with the iPhone camera
```

On Android, scan the code from inside Expo Go.

### Connecting to Perry

The app asks for Perry's address and a key. It needs a Perry that answers
`GET /api/version`; an older one gets "Update Perry on your computer".

Over Tailscale use the `https://…ts.net` address (`tailscale serve`). Over the
local network it is `http://<computer's address>:7377`, which needs Perry to
listen beyond this computer (`PERRY_HOST=0.0.0.0`) and is not encrypted: the
app says so.

Pairing by QR code, which gives a phone a key of its own, is not built yet.
Do not put the dashboard key on a phone you use day to day.

## Dashboard and Settings

The Dashboard tab is Perry's dashboard in a web view, signed in as this phone:
it loads `<address>/#key=<the phone's key>`, and the page trades the key for a
device session cookie, as `perry open`'s link does. It runs with the phone's
scope, so what a phone may not do says "Not available on this device". Links to
other sites open in the system browser, downloads and stored files go to the
share sheet (`src/dashboard/page.ts`), iPhone has pull to refresh, and
Android's back button goes back in the page first.

Settings pauses and resumes Perry and chooses what this phone is notified of.
The notification switches need a phone paired with a key of its own (not the
dashboard key) and a Perry with `push:setPrefs`.

The web target has no web view, so the Dashboard tab only works on a phone or
simulator.

## Checks

```bash
pnpm --dir mobile typecheck
pnpm --dir mobile export    # bundles for iOS and Android
```

## What is where

| Path | What is there |
|---|---|
| `src/app/` | The screens (Expo Router): pairing, then the four tabs |
| `src/perry/` | `usePerry()`, the connection, where the key is kept |
| `src/dashboard/` | The dashboard's web view, its links and downloads |
| `src/settings/` | Pause and the notification switches |
| `src/ui/` | The shared building blocks |
| `src/theme.ts` | Colours, fonts, radius and spacing from the dashboard |
| `metro.config.js` | Lets the app import `../client` and `../convex/_generated` |

`src/perry/store.web.ts` keeps the key in `localStorage` so the app can be
checked in a browser. The web target is not shipped.

In a development or store build (not Expo Go), `app.json` allows plain HTTP on
the local network: `NSAllowsLocalNetworking` on iOS, cleartext traffic on
Android.
