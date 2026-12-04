# Multi-device sync failure inventory

Written before implementing two-way sync. Every case names what must hold and how
the design holds it. The replay (run.ts) runs two real Perry servers with separate
homes and exercises each case marked **[replayed]**.

## Data

1. **Same field edited on both computers at once.** Both converge to the later
   write; a tie is broken the same way on both (the clock includes the device id).
   Per-field clocks, so edits to different fields of one document both survive. **[replayed]**
2. **Edited while offline on both, then reconnected.** Every edit made while apart
   reaches the other, nothing is lost, both end identical. **[replayed]**
3. **Deleted on one, edited on the other.** The deletion wins everywhere; a late
   patch never brings a deleted document back. Fields merge only within one life
   of a document (from one insert or delete to the next): deleted and made again
   on one computer while the other edited the old one, the new one wins whole, in
   whatever order the changes arrive. **[replayed: delete against a later edit]**
4. **Replaced (whole document) on one, patched on the other.** Fields the replace
   dropped stay dropped unless the patch came after it.
5. **A one-row table (installation, persona settings, WhatsApp link…) created on
   both while apart.** Such tables get one fixed id, so the two inserts are the same
   document and merge field by field, never two rows that `.first()` picks between. **[replayed]**
6. **The same natural key inserted on both while apart** (a pin, a view). `unique()`
   no longer throws; both computers pick the same row (oldest by index order, then
   id), and it stays so after the computer leaves sync.
7. **Changes arrive twice, out of order, or after an interrupted request.**
   Applying is idempotent and order-free; cursors only advance after a commit.
   SQLite assigns change sequences inside the write, including when another connection
   has written since this one started. Startup requeues the current state if it finds
   duplicate sequences left by older writers.
   New local writes wake an idle poll. Exchanges already sending changes and
   staged downloads finish before the next poll.
   **[replayed: catching up from the cursor after a restart]**
8. **A change is echoed back to the computer it came from.** It is not sent back
   (`via`), and if it were, it would change nothing.
9. **Search and vector indexes.** Applied documents update word search (triggers)
   and carry their vectors, so Brain search works on both without re-embedding.
   **[replayed: word search]**
10. **Live views.** A change applied from the other computer re-runs the dashboard's
    and the runner's queries exactly like a local one. **[replayed]**
11. **Tables that belong to one computer** (its update state, pet setup, the pet's
    "open this page", pairing codes, scheduler failures, WhatsApp's socket
    inbox and protocol state) never sync, so one computer's state never leaks onto
    the other.

## Joining

12. **The joining computer already had its own Perry.** Its data is copied to
    `~/.perry/sync-backups/before-sync-<time>/` (database, files, credential key,
    older backups) before it takes the other's data. The dashboard says so first.
    Its files, Perry's own folders (uploads, files, steps) and older backups move
    there only as its data is replaced, and move back if that fails, or at the next
    start if it stopped before the join committed (a record on disk says what moved); the connection to the other computer is saved in the same
    transaction as the new data, so a stop between them never leaves it emptied and
    connected to nothing.
13. **Credentials encrypted with a different key on each install.** The joining
    computer takes the group's credential key during pairing (encrypted with the
    pairing secret), so synced secrets decrypt on both. Its own older backups,
    encrypted with its previous key, move into the pre-sync backup with that key,
    so startup's backup check never fails. A key set where Perry starts (.env.local
    or the launcher's environment) would override the new one at the next start, so
    joining asks for it to be removed first. Older releases of `perry setup`
    copied the key file's value into .env.local. The join removes that copy before
    replacing the key, and fresh installs generate the key in Perry's home alone.
14. **Wrong, expired, reused or guessed pairing code.** Refused; ten misses close
    the code; it works once, for ten minutes, even when two computers try it at the
    same moment (it is used up in the turn that saves the computer it let in).
15. **Pairing over plain HTTP on a LAN.** Nothing readable crosses the wire: every
    sync request and file is AES-256-GCM encrypted with the pair's secret (the
    pairing exchange with the one-time code's 256-bit secret). A tampered or
    replayed request fails authentication or changes nothing.
16. **The host has several addresses (Tailscale, Wi-Fi, Ethernet) or one changes.**
    The code carries all of them. The joiner keeps the first address that can
    authenticate its reply and tries the others when it stops answering. The
    address can be changed in Settings.
17. **Perry only listens on this computer (PERRY_HOST=127.0.0.1).** Pairing says
    so instead of showing a code nothing can reach.
18. **This computer's runner after the join.** Its runner row was in the replaced
    data, so it is connected again with a new token at once (runner.json). The
    runner exits when its connection changes and connects again when `perry run`
    starts it (the replay starts it again). **[replayed]** A runner checks in well
    before it finishes starting; one still starting when its token is replaced
    stops on the rejected token instead, so the replay pairs only once both
    runners have finished starting.

## Versions and clocks

19. **One computer updated Perry, the other not yet.** Sync pauses with "Update
    Perry on X" when the schemas differ (every table's fields, their validators and
    its indexes, so a row one build's validators would refuse never reaches it); both keep working alone and catch up
    from their cursors after the update. Nothing is skipped. **[replayed: a request
    with another schema gets nothing and is refused; a tampered one does not open]**
20. **A table the receiver does not know.** The batch is refused whole and the
    cursor stays, so nothing is dropped while versions differ.
21. **Clocks disagree.** More than 30 seconds apart pauses sync with which
    computer's clock is off (online status and reminders rely on time), checked
    by the receiving computer before it applies anything sent; clocks
    are hybrid logical clocks, persisted, so a clock moved backwards never makes a
    new write lose to an older one, nor does an older deletion that wins over a
    newer edit lower the newest clock kept.
22. **Data migrations after an update** run only on the computer acting as main,
    so two computers never both create the migrated pages; the other receives them.

## Work that must happen once

23. **Crons (jobs, reminders, held messages, tasks, monitors, meetings, archive,
    embeddings, turn recovery) run on both.** They run only on the computer acting
    as main. Updates and the files-folder index stay per computer. **[replayed]**
24. **Scheduled functions** (snoozes, approval expiry, usage-reset waits) **made on
    a computer that is then switched off.** Scheduled calls sync. A short one
    (a minute or less) runs where it was made, next to its data; a longer one runs
    on the computer acting as main; one whose computer has been unreachable for
    two minutes past its time is taken over by the main. Claims sync, mutations
    leave the queue in the transaction that runs them, and whether a call is still
    this computer's is checked again as it is claimed. A call queued before this
    version has no computer: turning sync on makes it this computer's. **[replayed]**
25. **Main computer switched off.** With takeover on (default), the other takes
    over main duties after two minutes without hearing from it, and hands them back
    as soon as it hears from it again. **[replayed]**
26. **Handover overlap.** A computer that becomes main first completes an exchange
    with every computer it can reach (or waits 10 s), so it sees their claims
    before running anything.
27. **Both computers on, but unable to reach each other** (laptop off the home
    network without Tailscale). Two computers cannot tell this from "switched off",
    so with takeover on each does main duties until they reconnect, and a reminder
    or job can run on both. Settings says this, and takeover can be turned off so
    only the main computer ever runs them.
28. **Telegram polled by two computers** (Telegram answers 409). Only the acting
    main polls. Receipts sync, so updates Telegram delivers again after a handover
    are not handled twice.
29. **WhatsApp connected from two computers.** WhatsApp stays on the computer that
    holds its link; its session keys never sync. The other shows its status, and
    replies written there are sent by that computer (the outbox syncs). Linking is
    done by the main computer.
30. **Event triggers, folder watches and wake timers** run only on the acting main.

## Computers and turns

31. **A chat runs on the other computer.** Its turn syncs there, that computer's
    runner picks it up, and its streamed reply, steps and stop requests flow back
    live. **[replayed]**
32. **A new chat started on one computer picks the other's runner.** New chats
    prefer the runner of the computer you are using.
33. **The other computer's runner looks offline or online wrongly.** Its check-ins
    sync; clock skew is bounded (21).
34. **Desktop pets.** "The pet on this computer" was one shared row; each synced
    computer's own pet now has its own pet device, so a screen look or meeting asked
    of one pet is never taken by the other.

35a. **Perry asked mid-chat to do something on the other computer** ("do this on my
    PC"). `use_computer` moves the chat there and queues the request as its next turn;
    that computer's runner and engine do it, and the reply lands in the same chat. The
    computer it moved from does not do the work. A project whose folder is on one
    computer keeps its chats there (`queue_task` with `computer` covers a one-off).
    An offline computer, or one with no engine signed in, is refused with why. **[replayed]**

## Files

35. **A file uploaded or made on one computer is opened on the other.** Stored
    files and files in Perry's uploads, files and steps folders are copied before
    the document that names them is applied, so a row never arrives before its
    file. Paths inside Perry's folder are rewritten to this computer's. Each such
    file travels with its content hash, so one changed at the same path is sent
    again. **[replayed]**
36. **A file elsewhere on the other computer** (its Desktop). Never read from the
    same path here (it could be a different file), even after this computer stops
    syncing, and after it starts a new group; fetched from that computer when it is reachable, otherwise shown as on
    that computer. The computer that showed the code fetches from the one that
    joined at the addresses that one sends with each exchange. **[replayed: the
    laptop fetching the desk's]**
37. **The Library drops files it cannot find.** Background cleanup prunes only
    missing files this computer indexed inside its own Perry files and uploads
    folders. It keeps external paths, imported references, and storage-backed
    items. It checks the row and file again before it prunes the entry. **[replayed]**
38. **A file deleted from the Library on one computer** is removed from the other's
    copy too, so the files-folder index never brings it back.
39. **Files too big to copy** (over 128 MB) stay where they are and are fetched on
    demand, in parts, so no file sits whole in memory. A file that fails its
    checksum, or one the other computer could not take, holds its change back to be
    tried again; a change never arrives before its file.

## Removing

40. **A computer is removed.** Its requests are refused from then on and it shows
    that it was removed; it keeps its own copy. Leaving from that computer tells the
    other. The refusal is sealed with the secret the two shared, so another server at
    that address cannot make a computer stop syncing; and a computer removed while
    it was off stays removed when it starts again (only joining again brings it
    back). The remaining computers let go of its pending calls (it runs them on its
    own), and changes that were on their way when a computer left never land.
    **[replayed: removed while on]**

## Verification hygiene

41. The replay never uses the owner's Perry home, never starts an engine or a
    provider call, and deletes its homes, servers and ports on success or failure.
