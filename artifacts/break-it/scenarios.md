# Break it: how people will use the apps, and how they will break them

The phone app (`mobile/`), the desktop app (`pet/ --desktop`) and the Perry server they talk to. First as real
people use them, then as someone trying to break them. Each scenario says what should happen. Where a check in
[`run.ts`](run.ts) drives it end to end, the **Check** column names it (`B..`); the README says how to run them.

**Status** is what the last run saw:

- **pass**: the expected behaviour was seen end to end.
- **BUG-nn**: it does not do what is expected. See [Bugs](#bugs) for the repro, what was seen, the suspected
  `file:line`, and whether it is fixed here or handed to the area that owns it.
- **covered**: another check already drives it end to end. It names that check.
- **not run**: it needs a real device, a second machine or something this PC can't fake. It says why.

E-numbers (E1–E78) are the apps plan's edge cases. Where a scenario is one of them, it names it.

## 1. People and their journeys

### P1. First-time user, pairing from zero

| # | Scenario | Expected | Check | Status |
|---|---|---|---|---|
| P1.1 | Installs the app, opens it, scans the QR in Settings → Devices | Pair screen → chat list in a few seconds. The phone holds its own `dev_` key, never the owner key (E74, E78). | covered: apps-integration `pairByCode`, `pairByQrPayload` | covered |
| P1.2 | Types the code wrong (letters swapped) | "That code didn't work", with how to get a new one. The code survives 10 wrong tries (E1, E2). | B02 | not yet run |
| P1.3 | Taps Pair three times because nothing seemed to happen | One pairing, one device row, no "code already used" error from the extra taps. | B01 | not yet run |
| P1.4 | Types the address with `https://`, a trailing slash or spaces | Accepted the same as a bare address (`serverUrl`). | covered: mobile-chats | covered |
| P1.5 | Code older than 10 minutes | "That code didn't work. … Make a new code in Perry's Settings → Devices." Uses the server's clock, not the phone's (E1, E22). | not run: needs a 10-minute wait. The server's own expiry is used, and the words are the same as P1.2's. | not run |
| P1.6 | Perry only listens on loopback, no Tailscale | Settings → Devices says the phone can't reach it and offers `perry remote` (E3). | covered: pairing/network area | covered |
| P1.7 | Says no to the camera | Can type the code instead; "Open Settings" when asked twice. | not run: needs a real phone's camera prompt | not run |

### P2. Power user: thousands of chats, many agents running

| # | Scenario | Expected | Check | Status |
|---|---|---|---|---|
| P2.1 | 1,000+ chats | First page fast, more as you scroll, search finds an old one. | B70 | not yet run |
| P2.2 | A 10,000-line reply | The whole reply arrives and the phone can show its end; no freeze, memory bounded. | B14 | not yet run |
| P2.3 | A 300 KB paste (a log) | Sent and shown. | B12 | not yet run |
| P2.4 | Many agents running at once; the chat list's status dots keep up | Each running chat says "Working…", each waiting one "Needs your approval". | covered: chats area | covered |
| P2.5 | Thirty dashboard tabs, the desktop app, a pet and three phones, all at once | Every one of them gets live updates, or the ones that can't say why and still let you send. | B36 | not yet run |
| P2.6 | A script creating chats in a loop past the admission limit (3,000 calls/min) | 429 with Retry-After. The apps wait it out (E17); the owner's own tabs keep working. | B70 paces under it; the 429 path is covered by the pairing/network area | covered |

### P3. Commuter on a flaky train

| # | Scenario | Expected | Check | Status |
|---|---|---|---|---|
| P3.1 | The connection drops every few seconds through a reply | Reconnects by itself (backoff 1, 2, 5, 10, 30 s, E14). The reply ends up complete on screen, nothing doubled (E23). | B17 | not yet run |
| P3.2 | Steers in a gap between drops | The steer reaches Perry once, whatever answer is lost. | B17 | not yet run |
| P3.3 | The answer to a send is lost in a tunnel | "Checking…", then sent or "Not sent" with Retry. Never sent twice (E30). | B16 | not yet run |
| P3.4 | Types a message offline | It can be sent: the chat says it waits, and it goes once, by itself, when the connection is back. Unsent, the draft stays. | B18 (the draft); mobile-chats `offlineMessagesWaitAndGoInOrder` (sending) | not yet run |
| P3.5 | Train Wi-Fi's sign-in page answers instead of Perry | The banner names the sign-in page, not "Perry is down" (E19). Recovers by itself once signed in. | B31 | not yet run |
| P3.6 | Garbage in place of an answer: HTML with a 200, half a JSON body | No crash, no "Unexpected token". A read is asked again; a write is checked. | B30 | not yet run |
| P3.7 | Every answer takes 6 seconds | Screens load slowly but load; one tap sends one message. | B32 | not yet run |
| P3.8 | Wi-Fi to cellular, the LAN address gone, Tailscale's address left | Moves to the address that answers, same server id only (E4). | covered: pairing/network area | covered |

### P4. Three phones, two laptops and a desktop pet, all paired

| # | Scenario | Expected | Check | Status |
|---|---|---|---|---|
| P4.1 | An approval comes in | One push to each phone, never the command in it (E47). The desktop apps' trays count it. | B42; the tray in apps-integration `desktopPairedAsADesktopDevice` | not yet run |
| P4.2 | Answered on one phone, then tapped on another | The second tap says "Already answered on your phone: approved." (E45). | B42 | not yet run |
| P4.3 | Two devices answer at the same moment | First answer wins. The other is told who answered and how; Perry records the winner's device. | B41 | not yet run |
| P4.4 | One chat open on the phone, the desktop app and the dashboard | All three show the same reply as it streams. | B62 | not yet run |
| P4.5 | Two of them steer at the same moment | Both steers reach the reply, once each, in some order, on every screen. | B62 | not yet run |
| P4.6 | Removing one laptop | Only that laptop is signed out; the others stay connected. | covered: apps-integration `revokeThePhone` (the desktop stays) | covered |

### P5. A family member is handed the phone

| # | Scenario | Expected | Check | Status |
|---|---|---|---|---|
| P5.1 | Opens Settings → Devices in the phone's dashboard to pair their own phone | "Not available on this device". A phone can't pair others (E12, E70). | covered: apps-dashboard-security `deviceNeverReachesOwnerOnlyPlaces` (the phone app has no dashboard since the Dashboard tab went) | covered |
| P5.2 | Tries to see the owner key, rotate it, or change connector keys | Refused the same way. The owner key is never on the phone (E78). | covered: dashboard/security area | covered |
| P5.3 | Taps Pause Perry | Allowed: pausing is one of the phone's jobs. Resume works. | covered: apps-integration `settingsAndOnYourComputer_pauseRoundTrips` | covered |
| P5.4 | Unpairs the phone by accident | Back at pairing; its push token deleted (E72); pairing again replaces the old row (E8). | covered: apps-integration `pairByQrPayload` | covered |

### P6. A lost or stolen phone

| # | Scenario | Expected | Check | Status |
|---|---|---|---|---|
| P6.1 | The owner removes it in Settings → Devices | Its key, its dashboard session, its event stream and its push tokens stop working at once (E6, E72, E77). | covered: apps-integration `revokeThePhone` | covered |
| P6.2 | Removed in the middle of a reply | The phone is back at pairing within seconds, saying why. The reply still finishes for the owner. | B50 | not yet run |
| P6.3 | Removed while its dashboard tab is open | The open tab signs itself out at its next call or event; it shows no more data. | B51 | not yet run |
| P6.4 | The desktop app removed with its window open | The window goes back to pairing, saying why, its address filled in. | B64 | not yet run |
| P6.5 | The thief has the phone's screen unlocked | Nothing to do on the phone; the owner removes it from the dashboard (P6.1). | — | n/a |

### P7. Versions that don't match

| # | Scenario | Expected | Check | Status |
|---|---|---|---|---|
| P7.1 | Never updates Perry, updates the app (Perry older: no `/api/version`, 404) | "Update Perry on your computer" (E54, E76). Check again recovers after the update. | B33 | not yet run |
| P7.2 | Updates Perry, never the app (`apiVersion` newer than the app speaks) | "Update the app" (E54). | B33 | not yet run |
| P7.3 | The dashboard tab outlives an update | "Reload Perry" (DashboardVersionError), not a broken page. | covered: dashboard area | covered |
| P7.4 | The desktop app on another computer pairs with an older Perry | "Update Perry" from its own version check. | covered: desktop-app | covered |

### P8. Two Perry computers syncing

| # | Scenario | Expected | Check | Status |
|---|---|---|---|---|
| P8.1 | The phone is paired with one; a chat is started on the other | It shows on the phone after the sync. The phone talks to one server only (E13). | not run: needs two Perry servers syncing. artifacts/multi-device-sync drives sync itself. | not run |
| P8.2 | The same approval answered on both computers | First answer wins across the sync. | not run: as P8.1 | not run |

## 2. Mistakes and abuse

| # | Scenario | Expected | Check | Status |
|---|---|---|---|---|
| A1 | Send pressed three times in one go (a new chat's first message, then in the chat) | One message, one chat (E29). | B10 | not yet run |
| A2 | Allow once pressed twice | One answer, reported as approved. Never "already answered on your phone" because of your own second tap. | B40 | not yet run |
| A3 | Pair pressed three times | One pairing (P1.3). | B01 | not yet run |
| A4 | Sending while offline | The message waits in the chat and goes by itself (P3.4). Unsent, the draft stays. | B18 | not yet run |
| A5 | App killed mid-upload | On the next launch the message is shown as not sent, ready to retry (E50). | B19 | not yet run |
| A6 | App killed right after Send | The message arrives once. | B20 | not yet run |
| A7 | The phone's clock a day and a half ahead, timezone +14 h | Times and expiries come from the server (E22). Nothing says "expired" early, no "Invalid Date". | B61 | not yet run |
| A8 | A huge paste (300 KB) | Sent and shown (P2.3). | B12 | not yet run |
| A9 | A paste over the 2 MB request limit | Refused before sending, the limit named, the words kept. | B13 | not yet run |
| A10 | Emoji (ZWJ families), right-to-left text, zero-width characters, combining accents, an RTL override | Round-trips exactly. The title made from the first message never ends in half an emoji. | B11 | not yet run |
| A11 | A 10,000-line reply | Arrives whole and shows (P2.2). | B14 | not yet run |
| A12 | Random bytes renamed `photo.png` | Attached and sent. No crash on either side; the turn still runs. | B15 | not yet run |
| A13 | Two devices approving the same request at once | P4.3. | B41 | not yet run |
| A14 | Unpairing during a stream | P6.2. | B50 | not yet run |
| A15 | Revoking while the dashboard tab is open | P6.3. | B51 | not yet run |
| A16 | Perry restarting mid-reply | The phone says "Perry is restarting", keeps what it showed, reconnects by itself. The chat ends up settled, finished or with an error, never "Working…" forever (E15). | B34 | not yet run |
| A17 | Perry down while the desktop app is open | The tray shows it down, then reconnects by itself. | B63 | not yet run |
| A18 | Disk full while uploading | A plain error. The message is kept to retry, and goes once space is back. | B35 | not yet run |
| A19 | The server answering slowly | P3.7. | B32 | not yet run |
| A20 | The server answering with garbage | P3.6. | B30 | not yet run |
| A21 | A 60 MB file | Refused before upload, with the 50 MB limit named (E34). | covered: chats area (pick.ts `admit`) | covered |
| A22 | 11 attachments | Refused, "up to 10" (E34). | covered: chats area | covered |
| A23 | Holding the mic and getting a phone call | The partial recording is kept (E38). | not run: needs a real phone | not run: a chat has no mic for now (E38 is set aside) |
| A24 | A pairing link opened from another app with a server id that doesn't match | "A different Perry answers…". The code is never sent to it (E10). | covered: pairing/network area | covered |
| A25 | 10 wrong codes in a row | The code closes; a fresh one on demand (E2, E73). | covered: pairing/network area | covered |
| A26 | Opening a deep link to a chat that was deleted | "This chat isn't here". | covered: chats area | covered |

## 3. Races

| # | Scenario | Expected | Check | Status |
|---|---|---|---|---|
| C1 | The same chat open on phone, desktop and dashboard at once | P4.4. | B62 | not yet run |
| C2 | Steering from two devices at the same moment | P4.5. | B62 | not yet run |
| C3 | Stop pressed just as the reply finishes, again and again | The chat settles each time, never stuck running, no error row. | B60 | not yet run |
| C4 | Two answers to one approval | P4.3. | B41 | not yet run |
| C5 | Send while the phone moves to another of the server's addresses | It goes on over the new address, once (outbox `attach`). | covered: chats area | covered |
| C6 | A send whose answer is lost, retried as the connection returns | `sendReceipt` first, never sent twice (E30). | B16, B17 | not yet run |
| C7 | Removed while a send is on its way | The send fails quietly; the app is back at pairing. | B50 drives the removal mid-reply | not yet run |

## Bugs

Found by the run (`run.ts`) or by reading the code each scenario goes through. "Handed off" names the area that owns
the file; those were not edited here beyond a line, to keep clear of the agents working there.

| Bug | Scenario | Repro | Expected | Actual | Suspected file:line | Owner | State |
|---|---|---|---|---|---|---|---|
| BUG-01 | A5 / B19 | Attach a photo, type words, Send; kill the app while it says "Uploading"; open it again | The message shown as not sent, ready to retry (E50) | Gone without a trace: the outbox lives only in memory, so the words and the attachment are lost | `mobile/src/chats/outbox.ts:73` (`items` in memory, nothing written to storage) | chats | fixed: what isn't sent is kept on the phone (apps-chats `killedUploadFailedWithRetry`) |
| BUG-02 | P2.5 / B36 | Hold all 32 change-stream places (about 30 dashboard tabs, the desktop app's window and tray, a pet, the runner), then let the phone reconnect | Every client gets live updates, or the ones refused say so and can still send | The server's cap of 32 is shared by every client, and each dashboard tab holds its own stream, so the owner's tabs can lock the phones and desktop apps out. A refused phone then reports itself offline and disables the composer, though calls would still work | `app/api/backend/events/route.ts:41` (one shared `limit = 32`); `mobile/src/perry/connection.ts:383` (a refused stream reported as offline, `gate.calls` shut at the top of the loop); `mobile/src/app/(tabs)/(chats)/chat/[id].tsx:352` (`offline` disables sending) | pairing/network | handed off |
| BUG-03 | A9 / B13 | Paste more than 2 MB into the composer and Send | Refused before sending, the limit named, the words kept | The composer takes any length. The server answers 413 "This request is too large." without the limit; the row says "Not sent", and Retry fails the same way | `mobile/src/chats/composer.tsx:474` (no length check); `server/api.ts:23` (2 MB, unnamed in the message) | chats | handed off |
| BUG-04 | A10 / B11 | Start a chat whose first message has an emoji across its 80th UTF-16 unit | The title ends on a whole character | The title is cut by UTF-16 units and ends in half a surrogate pair (shown as �) until the runner renames it | `convex/dashboard.ts:1186` | chats (server) | **fixed here**: cut by code points |
| BUG-05 | A18 / B35 | Make Perry's storage folder unwritable (a full disk), upload a file | A plain error; the upload address still usable for the retry | The ticket is deleted before the file is written, so the failed write uses it up; a partly written file can be left behind; the route rethrows into a bare 500 | `server/runtime.ts:641` (ticket deleted first), `server/runtime.ts:565` (write not cleaned up on failure), `app/api/backend/storage/upload/route.ts:21` | chats (server) | handed off |
| BUG-06 | A11 / B14 | A 100,000-character reply on the phone | Readable by a screen reader in parts | The whole message text is also the row's accessibility label, so a long reply becomes one enormous label | `mobile/src/chats/rows.tsx:73` (`label={`${…}: ${message.text}`}`) | chats | handed off (minor) |
| BUG-07 | P2.5 | The event stream answers 429 with `Retry-After: 5` | The desktop app waits what the server asks | It ignores Retry-After and uses its own backoff | `pet/desktop/live.js` (`listen`, the backoff after a failed stream) | desktop | handed off (minor) |
