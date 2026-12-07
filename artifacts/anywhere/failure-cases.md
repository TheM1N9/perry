# Reaching Perry from anywhere, the computer's side: how it can fail

Written before the checks in `run.ts`. "Phone" is an iroh endpoint holding a private key of its own; "this route" is
the worker (`server/anywhere-worker.mjs`) that answers it and passes its requests to Perry on this computer.

## Who gets in

1. A device that was never paired dials Perry's public key and learns that Perry is there, or gets an answer.
2. It dials this computer's address and port directly, where the caller's key isn't known before the handshake.
3. A paired phone uses another paired phone's key: in a call, on the change stream, for a stored file, for a chat file.
4. The dashboard key is accepted on this route: in a call's arguments, as `Authorization`, as `x-perry-key`, or the
   dashboard's session standing in for it.
5. A call carries no key, or a runner's token, and a function that takes no key answers it.
6. Someone on the home network sends the header that marks this route, to pose as a phone or to dodge a check.
7. A removed phone keeps its open connection or its change stream, or gets back in after Perry restarts.
8. A phone paired again as a new device is still let in as the old one, or one iroh key names two devices.

## What it can reach

9. A page or address the phone app never uses answers: the dashboard, `/api/session`, `/api/backend/admin`, the
   runner's and sync's routes, browser control. Also by writing an allowed address oddly (`..`, `%2e`, `//`, a whole URL).
10. A header passes that makes the request look like it came from this computer: `host`, `origin`, `cookie`,
    `x-forwarded-for`, `x-perry-key`, or the route's own mark, sent by the phone.
11. A `set-cookie` in Perry's answer hands the phone a session.
12. A call a paired device is refused elsewhere (turning this on, changing the relays, replacing the key) goes through.

## Too much

13. One phone opens streams without end, or asks faster than Perry can answer, and the dashboard stops answering. Or it
    sends many requests down one stream without waiting for answers, past the limit, and those are never let go.
14. One phone connects over and over, and old connections pile up.
15. Strangers dialling fill memory or keep paired phones out.
16. A large upload or download is held whole in the worker's memory.

## The key

17. Perry's private key is readable in the database, in a log, in an answer, or on a command line.
18. It is copied to another computer by sync. Two computers would then answer as one.
19. Joining a sync group changes the key that secrets are sealed with, and the route never starts again.
20. Replacing it leaves the old one answering.
21. The worker, which parses what strangers send, holds Perry's other secrets in its environment.

## Staying up, and going away

22. The worker crashes and takes Perry with it, or is never started again, or is started in a tight loop.
23. iroh's library can't load on this computer, and Perry doesn't start.
24. Perry quits, or is killed, and the worker stays behind.
25. Turned off, the worker still runs, or phones stay connected.
26. It is on without the owner having turned it on.
27. An Intel Mac, which has no library, offers it, or something else breaks there.
28. A restart of the worker uses a stale mark, and Perry refuses every phone or trusts an old worker.
29. Settings says it is on while no relay can be reached.
30. A relay list that isn't one is saved and the worker can't start.

## Found while building it

31. A paired phone redials while a direct path is still up (3 seconds of silence, a screen opened again). iroh sends that
    call down the direct path, not through a relay, and Perry takes it for a stranger's.
32. Opening to direct calls for 31 lets a stranger in, or a removed phone by the address it had.
33. The app's own updates (`/api/phone-app`, signed code served without a key) are blocked, or arrive without the
    `expo-` headers that choose the right one. Or what lets them through lets more through.
34. A phone hides a second request in the body of a read (`GET`). Passed on without its framing, Perry reads it as a
    request of its own, from this computer and without the mark.
35. While the worker stops or is replaced, requests it has already passed on are refused as if the phone had been removed,
    and the app goes back to pairing.
36. Perry answers before a phone has sent its whole upload (too large), and the phone sees a broken connection instead,
    or the rest of the upload holds its stream open for good.
37. A router gives a phone the address and port another paired phone had. Calling again from there, it is taken for the
    other one and turned away.

# The phone's half

Checked by `phone-run.ts` with the phone's real Swift link, its real connection code, the real worker and a real Perry, on
a Mac. What only a phone can show is in the final pass on a device.

## Nothing changes for others

P1. A phone that isn't set up for this opens a port, dials a relay, or looks for Perry differently.
P2. At home or over Tailscale the phone goes through iroh anyway, or dials a relay it never uses, also while a silent
    Tailscale address is waited for.
P3. A direct address that answers late is passed over for good, or the phone stays on iroh after coming home.
P4. Away, the dead home addresses keep the phone waiting for longer than they must, or iroh's address is taken for an
    unencrypted one, as it is http.

## The port

P5. Expo's check at start comes before the port is open, or while iroh is still dialling, and is refused.
P6. The port differs after a restart, so Expo looks where nothing is.
P7. Another app holds the port: the phone sends its key to that app, or can't reach Perry at all.
P8. Closed and opened again at once, the app's own old connections keep it off its port.
P9. iOS takes the port away while the app is suspended, and it isn't opened again.

## The connection

P10. The path dies without a word (a network that drops UDP, Perry's computer asleep): the phone waits for iroh's own
     timeout. Or a quiet or slow Perry is taken for a dead path, and what was being sent is cut off.
    A computer that sleeps is said to be restarting.
P11. Perry's worker restarts and no longer knows the phone's direct address, so a call from it is ignored for good.
P12. A dial that gets no answer is never given up, and later requests wait on it.
P13. Many requests at once dial many times, or the endpoint being left is still in the way of the new one.
P14. The connection is kept, with its relay, long after the phone has stopped using it: an http client keeps its own
     connections open for minutes in case of another request.

## Requests

P15. Perry stops an upload early, and his answer is lost or the app waits for ever.
P16. The app leaves a request (a screen closes, the change stream ends) and Perry's end stays open.
P17. A large upload or download is held whole in memory.
P18. A request cut off half way looks like a whole answer.

## The key

P19. The phone's iroh key is in a log, a backup, or on another phone, or stays after unpairing.
P20. A removed phone keeps saying it can't reach Perry, when Perry told it that it was removed.
