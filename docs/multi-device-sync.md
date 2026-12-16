# Multi-device sync

Perry can run on two or more of your computers with the same chats, memory,
notes, to-dos, Library, settings and saved logins on each. Every computer keeps
a full copy and works on its own; changes go both ways whenever they can reach
each other, usually in well under a second. Perry can also move a chat from one
computer to another mid-conversation ("do this on my PC").

Every way this could go wrong, and what holds against it, is listed in
[artifacts/multi-device-sync/failure-cases.md](../artifacts/multi-device-sync/failure-cases.md);
[run.ts](../artifacts/multi-device-sync/run.ts) replays them with two real Perry servers.

## Setting it up

1. On the computer whose Perry you want to keep, open **Settings → Devices →
   Sync** and choose **Show a code for another computer**. The code works once,
   for ten minutes.
2. On the other computer, install Perry as usual, then in **Settings → Devices →
   Sync** choose **Join with a code** and paste it.

The joining computer **takes the other computer's data**. Whatever Perry had there
is first copied to `~/.perry/sync-backups/before-sync-<time>/` (database, stored
files, credential key and older backups) and is not merged in.

Both computers must reach each other: the same home network, or Tailscale from
anywhere. Perry listens on each computer alone until you let other computers in,
so each needs `PERRY_HOST=0.0.0.0` in its `.env.local` (`perry setup` asks;
then `perry stop` and `perry start`). Nothing needs to be reachable from the internet. Everything the
computers send each other, including files, is encrypted with a key only the two
of them hold, so a plain home network is fine too.

A third computer joins any of them the same way; changes pass through whichever
computers are connected.

## What syncs, and what stays on each computer

Synced: chats and their replies (live, while a reply streams), projects, Brain,
notes, to-dos, jobs and tasks, the Library and chat files, settings, contacts,
saved logins and service keys, and scheduled work.

Each computer keeps its own: its engines and their sign-ins, its runner, its
dashboard key, its Perry updates, its desktop pet's setup, WhatsApp's session, and
whether phones reach it without Tailscale.

Files in Perry's own folders (`uploads`, `files`, `steps`) and stored files are
copied to every computer before the change that names them arrives, and their
paths are rewritten to each computer's Perry folder. A file elsewhere on a
computer (its Desktop, a project folder) stays there; another computer fetches it
from that one when it is opened, while that one is on. Files over 128 MB are
fetched when opened rather than copied ahead.

## The main computer

One computer is **main**. It runs schedules and reminders, Telegram, monitors,
event and folder triggers, wake timers and the Brain's upkeep, so none of these
happen twice. Choose it with **Make main**.

With **Take over while the main computer is off** (on by default), another computer
does main's work after two minutes without hearing from it, and hands it back as
soon as it hears from it again. Two computers cannot tell "switched off" from
"switched on but unreachable", so if both are on but cannot reach each other (a
laptop away from home without Tailscale), both do main's work until they reconnect,
and a reminder or a job can then happen twice. Turn takeover off if that matters
more than having schedules run while the main computer is off.

WhatsApp stays on the computer it was linked on. Replies written on another computer
are sent from that one. To move it, unlink and link again; the main computer does the
linking. A copy of the session can be placed on another computer of the group (its
`whatsapp:auth:` rows copied as they are; every computer in a group shares the
credential key that seals them): while the computer holding WhatsApp
is silent for two minutes and the one with the copy acts as main, that one connects with
its copy and holds WhatsApp until it in turn goes quiet. A session copy is not kept in
step: each computer's copy goes stale while the other one uses WhatsApp, so after a
switch some chats may fail to decrypt a message until WhatsApp re-sends it, and if both
computers are on but cannot reach each other, they take turns disconnecting each other.
A copy is deleted once WhatsApp is unlinked or linked again.

## Working on another computer

Each chat runs on one computer at a time, and Perry's shell, files, apps and screen
are that computer's. Ask Perry to do something on another one and it moves there:

> Can you do this on my PC?

Perry hands the chat to the PC (`use_computer`), and the next reply runs there,
in the same chat, with the PC's files and apps. The chat stays on the PC until you
ask for another. For a one-off that reports back while the chat stays where it is,
Perry queues a background task on the other computer (`queue_task` with
`computer`). `list_computers` tells Perry which computers are online.

New chats start on the computer you start them from.

## When sync pauses

Settings shows each computer's state:

- **Update Perry**: the computers run versions of Perry whose data differs in shape
  (a table, field or index added or changed). Each keeps working on its own; once both are updated, sync catches up from where it stopped. Nothing is
  skipped.
- **Clocks apart**: their clocks differ by more than 30 seconds. Turn on automatic
  time on both.
- **Not reachable**: the computer is off, asleep or on another network. Change its
  address with **Address** if it moved.

**Remove** stops syncing a computer; it keeps the copy it has. **Stop syncing this
computer** does the same from that computer.

## How it works

- Every write in Perry's database also records, in the same transaction, a clock
  for each field it set (`server/sync/tracker.ts`). The clock is a hybrid logical
  clock: wall time, a counter, and the computer's id, so it never ties and never
  goes backwards.
- Computers exchange the documents that changed since each other's cursor
  (`server/sync/engine.ts`). Merging is per field, last writer wins, with a
  document's deletion winning over any edit, and fields merge only within one life
  of a document, so an edit to one since deleted never reaches it if it is made
  again (`server/sync/core.ts`). Applying is
  idempotent and order-free, so a change that arrives twice, or late, is harmless.
- One-row tables (the installation's settings, the WhatsApp link) have one fixed id
  on every computer, so the same row made on two computers is one document.
- Scheduled calls sync too. A short one (a minute or less) runs on the computer that
  made it, next to its data; a longer one runs on the main computer; a silent
  computer's overdue ones are taken over by the main one.
