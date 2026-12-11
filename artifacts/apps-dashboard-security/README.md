# The dashboard signed in as a device, and the apps' security

An on-demand check of the apps plan's E55–E58 and E70–E78. It runs one fresh
production Perry (temporary `PERRY_HOME`, a spare port, no runner) and a
headless Chrome. Chrome loads the dashboard signed in as a paired device, the way
the desktop app does, and it also runs the phone app's Expo web export. No model
is called, and Expo's push service is never contacted.

```bash
pnpm build
pnpm --dir mobile install
bun artifacts/apps-dashboard-security/run.ts /tmp/perry-dashsec-e2e   # PERRY_E2E_WEB=<export> reuses an export
```

The output folder gets `result.json` and screenshots. `result.json` holds each
check, what it saw, every dashboard page visited and any refusal on it. The exit
code is 0 only when every check passed.

It reuses Perry from `../engine-acp/harness.ts`, and Chrome and the app's export
from `../mobile-chats/phone.ts`.

## The checks

1. `deniedListIsCurrent`: every name in `DEVICE_DENIED` (`server/devices.ts`)
   is still a public function. A renamed function would otherwise leave its new
   name open to every phone.
2. `qrHoldsNoOwnerKey` (E74): `devices:pairStart` and its `perry://pair` link
   hold the code, addresses, server id and name, and never the owner key.
3. `codeGuessingIsLimited` (E73): nine wrong codes say "wrong" and the tenth
   closes the code, after which the right code no longer works. A flood of
   guesses meets the admission limit (429 with `X-Perry-Admission`).
4. `deviceNeverReachesOwnerOnlyPlaces` (E70): every `DEVICE_DENIED` function,
   called with a phone's key and with a desktop app's dashboard session, answers
   403 "Not available on this device". The one exception is `PHONE_MAY`: a
   phone's key may check for Perry's update and ask for it, and a desktop app's
   session may not. The other owner-only places refuse the
   device too: `/api/backend/admin` for the key, session and bearer,
   `/api/session/rotate` for the session (403 "Not available…") and the bearer
   (401), and the owner's browser controls (`/api/browser`, 403). The owner key
   keeps working.
5. `eventStreamNeedsAuth` (E71): the change stream refuses no auth and a wrong
   key (401). It lets in a phone's key, a phone's session and the owner.
6. `signedInByTheFragmentAsThePhone` (E55): `/#key=<device key>`, as a paired
   device's link opens it, becomes a device session. The key is gone from the address and
   the history. The cookie is HttpOnly, and no key sits in the page's storage.
7. `everyPageWithoutRawRefusals` (E58): every page, at phone width, as the
   phone: Home, Chat, a chat, Board, To-dos, Work, Brain, Library, Meetings, a
   project, Live, Connectors, Skills, Welcome, and all 15 Settings sections.
   None may show a raw 401/403, "wrong dashboard key", the owner's unlock form,
   "this page couldn't load", or an error toast other than "Not available on
   this device". Every refused call is listed in `result.json`.
8. `ownerOnlyControlsSayNotAvailable` (E58): Pair a phone or computer, Show a
   code for another computer (sync), and Add a computer (desktop pet) each say
   "Not available on this device". Settings → Dashboard key and the Updates
   section say so up front, with no Rotate key, Sign out or Check button. The
   sidebar has no update control.
9. `signOutNeverShowsTheOwnerForm` (E78): Sign out from ⌘K shows "Signed out on
   this device", never the dashboard-key form. The fragment signs back in.
10. `desktopAppSessionIsADevice`: a desktop app's key, at desktop width, gets a
    `desktop` device session, with the same scope.
11. `removedPhoneStopsAtOnce` (E72, E77): after `devices:remove`, its push
    tokens are gone, and its key, its session and new event streams get 401 at
    once. A stream already open closes at its next look (within 15 s). Its
    dashboard, reloaded or opened with the old key, says "This device was
    removed from Perry" without the owner's form. The desktop app stays paired.
12. `olderPerryAsksToUpdatePerry` (E76): the app pairs against a Perry that
    answers `/api/version` with Next's own not-found page, as a Perry from before
    it does, and shows "Update Perry" and where Updates are in its Settings,
    with no command to type. Once `/api/version` answers, Try again pairs.
13. `noOwnerKeyOnThePhone` (E78): the app holds a `dev_` key. The owner key is
    nowhere in its local or session storage, its cookies or its IndexedDB names.

Not checked here (needs a real device): Keychain/Keystore storage. The phone app
has no web view since the Dashboard tab went; the dashboard is on the computer.
