# Dogfooding the desktop app: the friction log

`friction-log.md` is what a new user and a daily user run into in the desktop
app, the snags fixed and the ones handed on. `walk.ts` makes its screenshots and
times: a fresh production Perry with the real runner and the fake engine
(`../engine-acp/fake-agent.ts`), the desktop app in the desktop room of
`../desktop-app/room.ts` (Xvfb, a private D-Bus and a stand-in notification
daemon), walked through as a person would, by its keys, links and buttons.

```bash
pnpm build
PERRY_E2E_XVFB=/path/to/Xvfb bun artifacts/ux-friction/walk.ts /tmp/ux-walk
```

It refuses a checkout with a `.env.local` (it writes a throwaway one while it
runs), and never touches your display, `~/.perry` or the owner's Perry.

## What it writes

`<outDir>/walk.json` lists each step, with its time and the page's text, and
`<outDir>/*.png` its screenshots:

- `new-*`: a brand-new user. The first window, the welcome page, a first chat
  and its reply (time to value), an approval, a file attached, the Board,
  To-dos, Library, Settings, pairing a phone, updates, Perry stopped and back.
- `daily-*`: a daily user. Opening again, a notification clicked, an approval
  from the chat it opened, the command palette. The tray has no screenshot: its
  items are the walk's last step in `walk.json`.

The phone's half (pairing, sending, approving) is `../apps-integration/run.ts`'s
screenshots.

## The screenshots the log keeps

The ones `friction-log.md` shows are in `shots/`, made small:

```bash
small() { python3 -c "from PIL import Image; import sys
i = Image.open(sys.argv[1]).convert('RGB'); i.thumbnail((960, 960))
i.save('artifacts/ux-friction/shots/' + sys.argv[2] + '.webp', quality=70, method=6)" "$1" "$2"; }
for p in /tmp/ux-walk/new-*.png /tmp/ux-walk/daily-*.png; do n=${p##*/}; small "$p" "${n%.png}"; done
# The phone's, from wherever ../apps-integration/run.ts wrote them, with "phone-" in front:
for n in 1-paired-by-code 6-needs-you; do small "/tmp/apps-int/$n.png" "phone-$n"; done
```

The log shows only some of them; delete the rest from `shots/`.

## How it could fail

Written before the walk.

1. Xvfb, dbus-daemon or the notification daemon does not start (room.ts throws).
2. The welcome page's main button is renamed: the walk then stays on it, and
   the next screenshot says so.
3. The message box (`[contenteditable][aria-label^=Message]`) or its send
   button is renamed, or sending fails: "the send button" or "my message in
   the chat" times out.
4. The fake engine never answers: "the first reply" times out at 90 s.
5. The file input is not in the page: `DOM.querySelector` returns node 0 and
   setting its files throws.
6. Nothing listens on Perry's port when it is stopped with `SIGSTOP` (the
   server is found by its port with `ss`, not by its command line): the walk
   stops there. A failed screenshot while it is stopped still continues it
   (`SIGCONT` in a `finally`).
7. Any step throwing ends the walk with exit status 1: `walk.json` says where,
   `walk-failure.png` shows it, and the `finally` removes `.env.local`, kills
   the apps and deletes Perry's home.
