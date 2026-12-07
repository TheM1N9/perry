# Pairing, keys and the network on the apps

An on-demand check of the apps plan's edge cases E1–E22: pairing, device keys
and network trouble, on the phone app (its Expo web export in headless Chrome)
and the desktop app on another computer (`pet/ --desktop` with its own
`PERRY_HOME`), against one fresh production Perry (temporary `PERRY_HOME`, a
spare port, the real runner driving the fake Grok agent). No model is called.

```bash
pnpm build
pnpm --dir mobile install && pnpm --dir pet install
bun artifacts/apps-pairing-network/run.ts /tmp/perry-pairing-e2e   # PERRY_E2E_XVFB=/path/to/Xvfb if it is not on PATH
```

The output folder gets `result.json` (each check, what it saw, and the last
requests each address was sent) and screenshots. The exit code is 0 only when
every check passed. It needs Linux, `Xvfb`, `dbus-daemon` and Python's `gi` for
the desktop half (see `../desktop-app/README.md`); elsewhere, or with
`PERRY_E2E_NO_DESKTOP=1`, that half is skipped. It needs `openssl` for the
stand-in ts.net certificate, and an IPv4 address on a local network.

## What stands in for what

Perry listens on loopback only, with `PERRY_HOST` unset, so its own pairing QR
lists no address (E3). Every address the apps are given is a proxy on this
computer's LAN address, each with a mode the check switches: passing calls to
Perry, gone (connections dropped), asleep (the request taken, never answered), restarting (502), another Perry (its own
`serverId`), busy (429 with `Retry-After` on the change stream), a Wi-Fi
sign-in page (a redirect, or HTML), or dropping one answer after its headers.

- `phone`: the app's own origin, serving the web export and Perry.
- `alt`: a second address of the same Perry (allowing the phone's origin).
- `other`: a different Perry.
- `captive`: the sign-in page.
- `tsnet`: `https://perry-e2e.example.ts.net:<port>` with a self-signed
  certificate, which Chrome is pointed at and told to accept; its answers can
  be held back, as while Tailscale issues a certificate.

Chrome is also told `perry-e2e-off.example.ts.net` does not exist (MagicDNS
with Tailscale off), and `100.101.102.103` is a Tailscale address no machine
has. The phone's clock is two hours fast throughout (every `Date` the page
makes). A network change is DevTools' offline switch, off and on; the app in
the background is the page's visibility. The check builds the pairing links
itself (`perry://pair?v=1&c=…&u=…&s=…&n=…`, as Settings → Devices does) with
the addresses it wants tried, in order.

## Checks

Phone:

1. `loopbackOnlyShowsNoQr` (E3): `devices:pairStart` has no address and no QR;
   Settings → Devices explains `perry remote` and `PERRY_HOST=0.0.0.0`.
2. `tenWrongTriesCloseTheCode` (E2, E1): nine wrong codes, the tenth from the
   phone, which says the code is closed and to make a new one; the right code
   then says expired or used. The dashboard's panel says "Closed after 10
   wrong tries" and its New code makes a fresh one.
3. `pairInOrderMatchingTheServerId` (E4, E10): a dead ts.net name, another
   Perry, then this one: paired with this one, every address kept, and the
   other Perry sent only the keyless `/api/version`.
4. `usedCodeSaysSo` (E1).
5. `timesFromTheServerClock` (E22): with the phone two hours fast, a to-do due
   in half an hour is not shown late, one half an hour ago is.
6. `lanAddressSaysItIsNotEncrypted` (E21).
7. `deniedFunctionSaysNotOnThisDevice` (E12): 403 with the words.
8. `oneStreamClosedInTheBackground` (E18): one change stream at most; none in
   the background; one again on return.
9. `restartingBannerAndBackoff` (E15, E14): "Perry is restarting", the chat
   list still shown, and looks after about 1, 2, 5 and 10 s, with jitter.
   Then `asleepIsNotRestarting`: no answer at all says Perry can't be reached,
   after the first look's 3 s.
10. `sendWaitsThenGoesOnce` (E15): sent as Perry goes away, "Checking…" until
    it is back, then one copy.
11. `lostAnswerCheckedBeforeSendingAgain` (E16): `sendChat`'s answer cut after
    its headers; `sendReceipt` is asked, unless the chat lists the message first,
    and nothing is sent twice.
12. `retryAfterHonoured` (E17): 429 with `Retry-After: 6` on the stream.
13. `movesToAnotherAddress` (E4, E14): the LAN address gone, a network change,
    the stream and Settings on the next address.
14. `differentPerryAtTheAddress` (E10): another Perry at every address: said,
    Pair again offered, nothing keyed sent to it.
15. `firstHttpsProbeWaitsForTheCertificate` (E20, E8): the first look at the
    ts.net address answered after 6 s is still taken; once warm, 3 s apply and
    the LAN address is taken. Pairing again leaves one row for the phone.
16. `removedPhoneWipesItsKey` (E6), `reinstallValidatesTheStoredKey` (E9): the
    removed key left in storage, as iOS keeps a Keychain item over a
    reinstall, is checked at launch and cleared.
17. `tailscaleOffSaysTurnItOn` (E5), `captivePortalInPlainWords` (E19).

Desktop app on another computer:

18. `desktopCodeErrorsInWords` (E1, E2).
19. `desktopPairsFromTheLinkInOrder` (E4, E10, E21): the link pasted as the
    address; paired with the matching Perry, all addresses saved, the other
    Perry sent nothing keyed, and the tray says the LAN address is not
    encrypted.
20. `desktopMovesToAnotherAddress` (E4), `desktopHonoursRetryAfter` (E17),
    `desktopSaysWhyItCantReach` (E5, E19).

Then `noKeyInLogs` (E11): neither the owner key nor any device key in Perry's
logs, the desktop app's output or the phone's console.

Not checked here: a real camera, the iOS local-network prompt, Keychain over a
real reinstall, real Wi-Fi to cellular, and owner key rotation (E7, covered by
`../desktop-app`).
