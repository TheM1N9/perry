# Friction log: Perry in the desktop app, as a new user and as a daily one

Walked on 2026-12-05 with `walk.ts` (README.md says how): a fresh production
Perry, the real runner and the fake Grok engine, the desktop app under Xvfb at
1280×840. The phone's half is `../apps-integration/run.ts`'s screenshots from
the same day. Times are from `walk.json`; the screenshots are in `shots/`.

## The walk in numbers

| Moment | Time |
| --- | --- |
| Opening the app to the window on screen | 1.0 s |
| … to the dashboard signed in (the welcome page) | 1.5 s |
| Send to my message in the chat | 24 ms |
| Opening the app to the first useful answer | 19.9 s (13 s of it the fake engine "working", by design) |
| Opening it again the next time, signed in | 1.2 s, on the page I left (Settings → General) |

## Snags, in the order I met them

Fixed here (F) or handed to who owns the file. "Fixed" means fixed in this PR.

| # | Where | What I ran into | Who |
| --- | --- | --- | --- |
| 1 | First window | White for about a second: the window appears on the dashboard's first paint, and the page is empty until it has signed in. ![The first window a new user sees: the welcome page](shots/new-01-first-window.webp) | **F, fixed**: `pet/desktop/cover.js` keeps the skeleton over the window until the page draws. The screenshot is now the welcome page, and `ux-desktop` checks it ("skeleton over the dashboard"). |
| 2 | Welcome page | Clear, and one main button ("Start chatting"). Nothing to fix. ![The dashboard after pressing Start chatting on the welcome page](shots/new-03-after-welcome.webp) | — |
| 3 | First message | Under the first message of a brand-new chat: "Preparing message" and **"Remove from queue"**. Nothing is queued as far as I can tell; "queue" is the first odd word Perry says. ![A first message with a file attached, showing Preparing message and Remove from queue](shots/new-09-attached-sent.webp) | **B**: `chat/message-delivery.tsx:12`, `chat/queue-remove-button.tsx:37`. Say "Sending…" and only offer removing when something is ahead of it. |
| 4 | First reply | A "Reply ready" toast lands on the chat I am reading, over my own message. ![The first reply, with a Reply ready toast over the open chat](shots/new-05-first-reply.webp) | **C**: `chat-announcer.tsx:77` drops only the action for the open chat; skip the toast too. |
| 5 | Approval card | The working folder takes three lines of `/tmp/claude-1000/…/workspace`; it pushes the command and the buttons down. "hallpc wants to run a command" names the computer by its host name. ![An approval card whose working folder takes three lines](shots/new-06-approval.webp) | **B**: `approval-card.tsx:124`. Shorten the middle of the path (full path on hover and copy); with one computer, "Perry wants to run a command on this computer". |
| 6 | Approvals from a notification | Every approval from an ACP engine that is not a shell command or an edit is filed as a command (`other: assistant__remember`), so the card shows a tool as the command `other: assistant__remember`. (The notification offers Approve only for a message or a contact, whose whole request fits in it; a tool's scope is in its detail, so either way it opens Perry.) | **D**: `runner/engines/acp.ts:1015`. File a tool call as kind `tool` with its title. |
| 7 | Board | At 1280 px the six columns don't fit: Done, where a new user's results are, is cut off behind a horizontal scroll, and four empty "Nothing here" columns take the screen. "new task" and "pause" are lowercase. A chat that is preparing its turn sits in Queued ("Ready to start · preparing") while the chat says "Working for 3s". Done cards say "grok via hallpc". ![The Board at 1280 px wide, with the Done column cut off](shots/new-10-board.webp) | **Board agent** (sent to its thread). |
| 8 | To-dos, Library | Good empty state; the attached file is in the Library at once. | — |
| 9 | Pairing a phone | Says plainly why a phone can't reach Perry yet and what to turn on, before showing a QR that would not work (E3 holds). ![Pairing a phone: why the phone cannot reach Perry yet, and what to turn on](shots/new-15-pairing-code.webp) | — |
| 10 | Perry stopped answering | Eight seconds after Perry froze, Settings shows nothing at all: it looks exactly as it does when Perry is fine. Only a chat's composer has a "Can't reach Perry's server" note. ![Settings while Perry is not answering, looking as it does when Perry is fine](shots/new-17-offline-dashboard.webp) | **C** (with **D**'s staleness signal): a shell-level "Can't reach Perry, showing what it had at 1:59". |
| 11 | Tray | Two separator lines in a row between the pet and Perry's own items (and around an empty group on a paired computer). | **F, fixed**: empty groups collapse; `ux-desktop` checks `tray:noEmptyGroup`. |
| 12 | Notification, next day | "Perry needs your approval: A command is waiting in RUN echo daily approval." Clicking it opens that chat, signed in; the chat shows its loading skeleton for a moment, never a blank. ![The chat a clicked approval notification opened, with the approval card](shots/daily-02-from-notification.webp) | — |
| 13 | Command palette | Ctrl+K works and lists "New chat Ctrl+Shift+O". In the desktop app Ctrl+N now opens a new chat. ![The command palette opened with Ctrl+K](shots/daily-04-palette.webp) | **C**: `shell.tsx` shortcuts; show Ctrl/⌘+N under `html[data-desktop]`. |
| 14 | Phone | The large title is clipped behind the tab bar ("Cha", "Nee"). The approval card spells out the full working folder twice (folder, then "Always allow saves a rule … in <path>"). ![The phone app after pairing by code, its large title clipped behind the tab bar](shots/phone-1-paired-by-code.webp) ![The phone app's approval card, spelling out the working folder twice](shots/phone-6-needs-you.webp) | **E**. |
| 15 | First open of `/` | The root page renders nothing until the status and the **whole** chat list have loaded, then redirects (`home.tsx:18`). The cover hides it in the desktop app; a browser tab still sees it. | **C** (the known chat-list issue). |

## Product judgment

- **Job to be done.** "Get something done for me (a reminder, a plan, a task on
  my computer) without watching it, and tell me when it needs me or is done."
  The desktop app's part is the second half: be there, cost nothing while
  waiting, and bring me back at the right moment.
- **Time to value, and the aha.** 1.5 s to a page I can type in, 24 ms from Send
  to my words in the chat, and the first answer as fast as the engine gives
  it. The aha is the approval: Perry asks before it runs something on my
  computer, I press Allow once, and it says "I ran echo hello from the walk.
  It finished." The next day the notification takes me straight to that.
- **Sensible defaults.** Access starts at Ask. Usage diagnostics are off.
  Theme follows the system. Notifications are on, but not while I am at the
  desk; "at the desk" now means focused and used in the last minute (E48),
  not just focused.
- **Escape hatches.** Decline beside Allow once, Stop in the composer, Cancel
  on a pairing code. Each desktop error screen has one main button and a
  quieter way out, with Perry's own output under a closed "Details".
- **Pit of success.** Allow once is the main button; "Always allow" is behind
  "Save a rule for future requests". Nothing can be approved blind from a
  notification: only a message or a contact, whose words are the notification's
  whole text, has Approve there; a command, a tool or a file opens Perry, where
  it can be read first.
- **Low floor, high ceiling.** Floor: one button on the welcome page, three
  suggestions under the composer. Ceiling: `/` commands, `$` skills, Ctrl+K,
  Ctrl/⌘+1–6 to each place, projects, access levels and rules.
- **Kano.** Must-haves: notifications that arrive once, a window that reopens
  where it was left (both checked in `ux-desktop`). Performance: the app
  asleep in the tray wakes about 100 times a minute, down from about 1,580
  (`ux-desktop` idle). Delighters: "Up late" over the composer at night, a
  quiet "Approved" after approving from a notification, the notification
  landing in the chat it is about.
- **Peak-end.** The peak is the approval and its "It finished". The end of a
  day is the app slipping into the tray and opening again on the same page
  in a second. The worst moments were the blank first window (fixed) and
  the "Reply ready" toast over the chat I was already reading (#4, for C).
