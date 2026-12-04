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

### Pairing with Perry

On the computer, open Perry's Settings → Devices and make a pairing code. On the
phone, scan its QR code (in the app, or with the camera app, which opens the
`perry://pair?…` link in the app), or type the code and Perry's address. The
code works once, for 10 minutes, and is traded for a key of this phone's own,
kept in the Keychain or Keystore. It needs a Perry with devices
(`devices:redeem`) and `GET /api/version`; an older one gets "Update Perry".

The QR code lists every address Perry has, in order: the `https://…ts.net` one
(`tailscale serve`, see `perry remote`), the Tailscale IP, then the local
network. The app takes the first that answers with the right server id, and
looks again when the network changes or the app comes back to the foreground.
A local-network address is `http://<computer's address>:7377`, which needs
Perry to listen beyond this computer (`PERRY_HOST=0.0.0.0`) and is not
encrypted: the app says so.

The banner tells apart this phone being offline, the network being in the way
(a Wi-Fi sign-in page, DNS), Tailscale being off on the phone, Perry restarting
and Perry not being reachable. A phone removed in Settings → Devices goes back
to pairing and says why. Unpairing forgets the key on the phone only; remove
the phone in Settings → Devices too.

## Dashboard and Settings

The Dashboard tab is Perry's dashboard in a web view, signed in as this phone:
it loads `<address>/#key=<the phone's key>`, and the page trades the key for a
device session cookie, as `perry open`'s link does. It runs with the phone's
scope, so what a phone may not do says "Not available on this device". Links to
other sites open in the system browser, downloads and stored files go to the
share sheet (`src/dashboard/page.ts`), iPhone has pull to refresh, and
Android's back button goes back in the page first. A "meeting notes ready"
notification (`/dashboard?meeting=<id>`) opens that meeting's page.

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
| `src/perry/` | `usePerry()`, pairing, finding the server's address, the connection, where the key is kept |
| `src/dashboard/` | The dashboard's web view, its links and downloads |
| `src/settings/` | Pause and the notification switches |
| `src/chats/` | The Chats tab's parts: list pages, the outbox that sends each message once, uploads, voice notes, the composer and message rows |
| `src/ui/` | The shared building blocks |
| `src/theme.ts` | Colours, fonts, radius and spacing from the dashboard |
| `metro.config.js` | Lets the app import `../client`, `../lib`, `../convex/_generated` and `../convex/lib` |

`src/perry/store.web.ts` keeps the key in `localStorage` so the app can be
checked in a browser. The web target is not shipped. In a browser, photos in
messages do not load: React Native Web's `Image` sends no `Authorization`
header, which Perry's `/api/media` needs. iOS and Android send it.

In a development or store build (not Expo Go), `app.json` allows plain HTTP on
the local network: `NSAllowsLocalNetworking` on iOS, cleartext traffic on
Android.
