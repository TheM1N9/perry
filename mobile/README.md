# Perry for iPhone and Android

An Expo (React Native) app that talks to the Perry on your computer. It has its
own lockfile, as `site/`, `pet/` and `film/` do. Its screens are built from
[T3 Code](https://github.com/pingdotgg/t3code)'s mobile components (MIT, see
`licenses/t3code-LICENSE`), ported under `src/t3/` with the same file layout and
styled with Tailwind classes through [uniwind](https://uniwind.dev) (`global.css`,
colours in `src/t3/theme/perry-theme.json`, `pnpm --dir mobile theme` writes
`theme.css` from it). Those components need native modules Expo Go doesn't
include (keyboard-controller, reanimated, gesture-handler, native menus), so the
app runs as a **development build**: Perry's own app, built once with Xcode or
Android Studio, then loading its JavaScript from Metro.

## What is on the phone

Four tabs: **Chats**, **Board**, **To-dos**
and **Library**. Settings opens from the gear at the left of the Chats header,
as a page over the tabs (`src/app/(paired)/settings/`). A chat, a piece of the
Board's work, a file and a meeting open full screen over the tabs too, and a
task's question, a change to Brain and a to-do open as sheets.

What needs a bigger screen or the computer's own permissions stays on the
computer, and Settings → On your computer names each such area in the
desktop's words (Riff, Brain, Projects, Apps & skills, the desktop's Settings
sections and the rest). Nothing in the app asks you to type a command.

## Build and run it

On a Mac with Xcode and CocoaPods (`brew install cocoapods`):

```bash
pnpm install                                   # at the repository root: the backend's types
pnpm --dir mobile install
cd mobile
pnpm exec expo prebuild --platform ios --clean # writes ios/ (not committed)
pnpm exec expo run:ios                         # builds, installs on the simulator, starts Metro
```

`expo run:ios --device` builds for an iPhone plugged into the Mac. Xcode signs it
with the Apple ID signed in under Xcode → Settings → Accounts; the iPhone needs
Developer Mode on (Settings → Privacy & Security). With a free Apple ID the app
stays installed for 7 days and can't have push. The push switch is read when
`ios/` is generated (`expo run:ios` doesn't regenerate an existing `ios/`) and
again during the build, so keep it set for both:

```bash
export PERRY_IOS_PUSH=off PERRY_IOS_SHARE=off
pnpm exec expo prebuild --platform ios --clean
pnpm exec expo run:ios --device --configuration Release
```

A debug build loads its JavaScript from Metro on the Mac. For a phone that should
work away from the Mac, add `--configuration Release`, which builds the
JavaScript into the app.
### Android

With the Android SDK (platform 36 or later, its build tools and an emulator or phone) and JDK 17 (`ANDROID_HOME`
and `JAVA_HOME` set):

```bash
cd mobile
pnpm exec expo prebuild --platform android --clean       # writes android/ (not committed)
pnpm exec expo run:android --variant debug               # builds, installs, starts Metro
pnpm exec expo run:android --variant release             # JavaScript built in, signed with the debug key
```

A debug build asks Metro for a manifest signed like the app's updates, so start Metro with
`expo start --dev-client --private-key-path <key>` for a certificate you made yourself
(`expo-updates codesigning:generate`, with `certs/phone-updates.crt` swapped for the new one while you work, never
committed). On an emulator `adb reverse tcp:8081 tcp:8081` lets it reach Metro, and Perry on the same computer is
`http://10.0.2.2:<port>`. A device that is not an emulator ought to build one ABI only (`-PreactNativeArchitectures=arm64-v8a`).

What is iPhone-only stays out of the Android build by itself: `perry-live-activity`, `perry-private-files` and
`t3-native-controls` list only `apple` in their `expo-module.config.json`, and the app-intents, live-activity and
share-extension plugins change only the Xcode project. `perry-anywhere` and `perry-share` have Kotlin
(`modules/*/android`). iroh's builds for computers, which its Android library brings along, are left out of the APK
(`app.json`, `packagingOptions`), and `modules/perry-anywhere/android/consumer-rules.pro` keeps iroh's JNA bindings out of
R8's way in a release build.

What Android doesn't have yet: push (needs a Firebase file, so Settings → Notifications says the build can't
receive them and the Board stays), lock-screen live updates for a recording or a running reply, app shortcuts (the
Siri equivalent) and Pause and Stop in the recording's notification. (Most of these have since landed: see the sections below.)

**Predictive back** is on (`android.predictiveBackGestureEnabled` in app.json, `enableOnBackInvokedCallback` in the manifest). The native
stack, the sheets, the tabs and the recording's own `BackHandler` all answer to it; checked on Android 16 with the back gesture.

**Notifications on Android** show Perry's silhouette (`assets/notification-icon.png`, white on transparent, which expo-notifications makes
into `notification_icon` for every density, with the app's teal `#0c7a70`; `assets/notification-icon.svg` is its source). A push that comes
while the app is in front is shown too, as on the iPhone: expo-notifications hands a data-only message (what Perry sends) to its handler only
when the app is in the background, so `showInForeground` in `src/push/device.ts` presents it as a local notification of the same channel,
tag, buttons and data.

**Signing a release.** `plugins/android-signing` makes the release build's signing config in the generated `android/app/build.gradle`,
from three environment variables Gradle reads at build time (the password is never printed, and never in a file of the repository):

| Variable | Default |
| --- | --- |
| `PERRY_ANDROID_KEYSTORE` | `~/.perry-android/perry-release.keystore`, when it exists |
| `PERRY_ANDROID_KEY_ALIAS` | `perry-release` |
| `PERRY_ANDROID_KEYSTORE_PASSWORD_FILE` | `~/.perry-android/keystore-password.txt` (the store and key share it) |

```bash
pnpm exec expo prebuild --platform android --clean
cd android
./gradlew assembleRelease     # app/build/outputs/apk/release/app-release.apk
./gradlew bundleRelease       # app/build/outputs/bundle/release/app-release.aab
$ANDROID_HOME/build-tools/<version>/apksigner verify --print-certs app/build/outputs/apk/release/app-release.apk
```

The signed APK's certificate has the SHA-256 `3A:F9:2E:A5:…:8A:F3`, which is what Firebase and Google Play are told to
expect. Without the keystore or the password file the release build falls back to the debug key and says so in Gradle's
output: that APK installs, but it is not Perry's, and a phone with the signed one can't take it as an update (nor the other
way round: uninstall first). The keystore and the password live in `~/.perry-android/` (mode 600) and are never committed
(`.gitignore` refuses `*.keystore`, `*.jks`, `*.p12` and `keystore-password*`).

Once installed, `pnpm --dir mobile start` serves the JavaScript to it; native
changes (a new native module, `app.json`) need the build again.

### Updates

Each nightly carries the app's JavaScript and assets as an update for the iPhone
app already installed (`phone-app.tar.gz`). `scripts/app-update.mjs` makes it and
`scripts/sign-app-update.mjs` signs it, in two jobs of `desktop.yml`: the one that
runs packages never has the key. An update is only for a build whose native side has
the same hash (`fingerprint.config.js`); a change to a native module, a permission
or `app.json` needs the app built again. Nightlies make it for an iPhone app built
with `PERRY_IOS_PUSH=off PERRY_IOS_SHARE=off`, so one built with push or the share sheet gets none.

Perry serves it at `/api/phone-app` (`server/phone-app.ts`). A nightly of Perry
carries the one made from its own commit. A stable release carries none yet, as the
key is only for `main`. A Perry run from git gets the nightly's once an iPhone
is paired, and only one no newer than himself.

The app (`src/updates`) checks them with the certificate it was built with,
`certs/phone-updates.crt`, valid until December 2046. Its private key is the
secret `PHONE_UPDATE_KEY` of the GitHub environment `phone-app-signing`, which
only `main` may use. A new certificate, or a lost key, means installing the app
again. Without the key, or when the update can't be made, the nightly goes out
without one.

It looks for an update at each start and each time it reaches Perry, gets it in
the background, and runs it from the next start, or at once from Settings →
Update. An update that closes the app twice in a row within 30 seconds of opening
is never opened again: the one before it is, and the built-in app after that.
Going back works only if the older version can read what the newer one saved, so
only ever add to what is kept on the phone (`src/chats/kept.ts`).

That, and updates from any of Perry's addresses, are in `patches/expo-updates`,
for iPhone only. Check it again at each Expo upgrade. Both the app and its updates
are dated by their commit, and the phone takes only a newer one. An app built with
uncommitted changes, other than to `app.json`, is dated by when it was built.

### Pairing with Perry

On the computer, open Perry's Settings → Devices and make a pairing code. On the
phone, scan its QR code (in the app, or with the camera app, which opens the
`perry://pair?…` link in the app), or type the code and Perry's address. The
code works once, for 10 minutes, and is traded for a key of this phone's own,
kept in the Keychain or Keystore. It needs a Perry with devices
(`devices:redeem`) and `GET /api/version`; an older one gets "Update Perry".

The QR code lists every address Perry has, in order: the `https://…ts.net` one
("Reach Perry from anywhere" in Settings → Devices, over Tailscale), the
Tailscale IP, then the local network. The app takes the first that answers with
the right server id, and looks again when the network changes or the app comes
back to the foreground. A local-network address is
`http://<computer's address>:7377`, which needs "Let other devices reach Perry"
turned on and is not encrypted: Settings → Connection says so.

A phone set up for it also has a way that needs neither (`src/perry/anywhere.ts`),
used only when none of those addresses answers. The native module
`modules/perry-anywhere` opens `http://127.0.0.1:47377` on the phone and carries what
comes in there to Perry over [iroh](https://iroh.computer), encrypted, directly or
through a relay. If another app has that port it takes the next free one, up to 47386.
An iPhone keeps to the one it took and opens it before any JavaScript runs, as the
app's updates are asked for at that address too. No phone is set up for it yet: that
comes with pairing. `artifacts/anywhere/phone-run.ts` checks the link and how the app
uses it on a Mac, without building the app; the module around it needs a phone.

A pairing link opened while the phone is already paired asks first, in an
action sheet (`src/perry/pair-link-sheet.tsx`; `src/app/+native-intent.tsx`
keeps the router off the pair screen, which is shut while paired): the same
Perry says "Already paired with this Perry" and nothing changes; another one
asks "Pair with the new Perry? This phone will forget <name>.", and Pair
unpairs and pairs with the new one on the pair screen, under one "Pairing…"
from the tap until the new Chats is up; the screens swap under it without
sliding (`src/perry/pair-link.ts`, `src/app/_layout.tsx`). If the pairing fails,
the pair screen shows why. The same Perry is told by the link's server id; a link without one
is the same Perry when it names an address in use or one of its addresses
answers with this Perry's id, and one whose addresses don't answer says so
and changes nothing.

The banner tells apart this phone being offline, the network being in the way
(a Wi-Fi sign-in page, DNS), Tailscale being off on the phone, Perry restarting
and Perry not being reachable. A phone removed in Settings → Devices goes back
to pairing and says why. Unpair this phone, in Settings and asked first in an
action sheet, forgets the key and everything kept on the phone (chats, Board,
to-dos, the Library's lists and downloads), and asks Perry to forget its push
token (`push:unregister`) when Perry can be reached. The device stays listed in
Perry's Settings → Devices, without a push token, until it is removed there.

## Chats

The Chats tab lists chats as T3 Code's home list does: a chat's title, the time of
its last message, and where it stands in words, status first in T3's order: Approval
(with what Perry wants, "Perry wants to run a command"), Question, Working with its
time ticking each second by Perry's clock ("Working · 0:08"), Failed, Not sent, and New
reply for a reply not yet seen; under the title, the chat's last message (Perry sends
it with the list when asked, `preview`); a guest or group chat is marked read only. A banner on top, "Needs you · 2 things are waiting", opens the
Board while approvals or questions wait. When something is wrong, Perry's status takes
the title's place after 0.8 s ("Connecting…", "Reconnecting…", "Can't reach Perry",
"Perry is paused"), and one notice says why, with Try again; loading lines and spinners wait 0.4 s and then stay at least 0.4 s
(`src/ui/steady.ts`). Search looks through titles and messages. Swiping a chat left
past the middle settles it, with a light haptic as it arms and Undo in the notice at
the foot for 5 s; a shorter swipe shows the Settle button. Settled chats wait under
Settled, a shelf with its count at the end of the list, each a swipe from coming
back. New chat is the pencil in the header on iPhone and the floating button on
Android. A cold start paints the list as last seen at once, with a thin line under
the header while Perry's comes (`src/ui/progress-line.tsx`); without Perry that list
stays, read only, and says it can't reach Perry; with nothing kept, the tab says so.

## New chat

The app opens on New chat (`src/perry/place.tsx`): back within 15 minutes it is where
it was, also after the phone closed it; after that it is New chat, with what was typed
still there, unless an answer, a note or a title is half typed: that screen stays
(`src/perry/unsent.ts`). A notification or a link goes to what it is about instead. The tabs are
under it: Back shows Chats, and the button at the right, "2 waiting", the Board.

A chat has one composer (`src/chats/composer.tsx`), the same with the keyboard open or
closed: add, the text, the engine's logo and Send on one line. A message that wraps gets
the whole width over that row, up to six lines, then scrolls. What is typed and not sent
is kept on the phone, for each chat (`src/chats/drafts.ts`).

The logo opens Chat settings (`src/app/(paired)/chat-settings.tsx`): the model, how long
it thinks, what it may do and, with more than one computer, where it runs, all as the
paired Perry offers them (`src/chats/picks.ts`). A new chat's go with its first message;
Full access is for that chat only. A Perry too old to say leaves the logo out.

The newest words of the last five chats opened are kept on the phone (`src/chats/kept-messages.ts`),
so the app opened on one of them shows it at once: in the cache folder, which isn't backed up, and
on iPhone readable only while it is unlocked (`modules/perry-private-files`). They are deleted when
Perry's vault changes, when the connection comes back, and on unpairing; after the first two, Perry's
next answer is kept instead.

Without a connection a message still sends: it says "Waiting for a connection", and goes
when Perry is back, in order, also after the app was closed (`src/chats/outbox.ts`).

Projects (`src/chats/projects.ts`) show where the paired Perry has them: a pill over the list
shows one project's chats, with its instructions beside it; New chat started there is in it,
and says so; a chat's ••• menu moves it, with Undo, renames it or settles it.

A chat has no mic. Recording (`src/chats/voice.ts`, `voice-note.tsx`) is kept for Riff.

## The Board

The Board tab, in the desktop Board's lanes (`src/board/lanes.ts`), shows what
needs you (approvals, chats' and tasks' questions, changes to Brain, results
to review), what Perry is working on (with a timer that counts on its own),
what is up next (queued tasks, schedules with their time, and schedules missed
while paused, to run or skip), what was done today, and what failed. Its badge
counts approvals waiting, tasks' questions and replies' questions, as the
desktop's Needs you count does (not results to review or failures). An approval is answered on its row (Decline, Allow
once; its folder, the reviewer and Always allow under Details); a chat's
question opens its chat; a task's question and a change to Brain open in a
sheet (`/ask/<question|approval>:<id>`); everything else opens its work page
(`/work/<id>`): how long it has worked, what was asked, the engine and
computer, what its latest run did, and Stop, Add a note (to a running task,
or to a running reply, which takes it in), Answer, Run now or Skip. Making
or editing tasks and schedules stays on the computer, as do Perry's upkeep,
sub-agents, page watches and goals. The header's Pause pauses and resumes
Perry; while it is paused the header's title says so. What an answer led to
is one line that goes by itself. The Board paints at once from the copy kept
on the phone, and offline shows that copy, read only, and keeps the badge's
last count.

An open chat docks what its reply waits on above the composer, as T3 Code's
thread screen does (`src/chats/dock.tsx`, `src/t3/features/threads`): the
oldest approval, with how many more wait, over the composer, and the oldest
question (a reply's, or the task's the chat belongs to) in the composer's
place, collapsible to a bar. Both answer through the Board's calls and logic,
go when answered anywhere or when they run out, and can't be answered offline.
While an approval waits, the composer stays under it and a message steers the
reply, as on the dashboard.

## To-dos

The To-dos tab is the owner's own to-do list, the one the desktop pet keeps on
screen. "Add a to-do" reads what is typed the way the desktop does (`lib/when.ts`):
"call Sam 2pm" shows "Today, 2:00 PM · “call Sam”" before it is added, and a
repeat said with it ("every monday") makes it repeat. Below it, Today (late ones
first), Later (dated after today, then those with no time) and Done today, with
the streak in the header and a sparkle on what Perry added. The tab's badge
counts what is due today or late, as the pet's "left today" does; offline it
counts the kept copy.

The circle ticks a to-do off. Swiped right it moves to tomorrow at its time (9
in the morning when it has none; one already due tomorrow goes a day later),
swiped left it is deleted. Moving, deleting and completing a one-off to-do
offer Undo for 5 seconds above the tab bar. Completing a repeating to-do
adds its next occurrence. A screen reader gets Done, Tomorrow and Delete
as actions on the row. A tap opens its sheet (`/todo/<id>`): the
title, when (the phone's own date and time picker, wheels in the sheet on
iPhone; a field read the same way as
"Add a to-do" in a browser), how it repeats (as the desktop offers: every day,
weekdays, every week, every month), and Delete, asked first. The list paints
from the copy kept on the phone and offline shows it, read only.

## The Library

The Library tab has Perry's Library and Meetings, switched by a segmented
control at the top (SwiftUI's on an iPhone, T3's flat one on Android and in a
browser).

Files is a grid of every file you gave Perry and every file it made: a
picture shows itself, anything else its kind and the end of its name, each
with its name and date. All, Made by Perry and From you filter it, the search
finds files by name, and it is grouped by how recent each file is (Today,
Past week, Past month, Past year, Earlier), in the words of the desktop's
filter. A file opens its page (`/file/<id>`): a picture full width (pinch to
zoom on an iPhone), any other file opened in the phone's own viewer (Quick
Look on an iPhone, the app that opens it on Android), its size, when it came,
who made it, and the chat it came from, which opens. Share downloads it and
opens the share sheet; Delete asks first, in the desktop's words, and says so
when the file stays on the computer.

A file's bytes come from Perry's `/api/media/library/<id>` with this phone's
key in a bearer header, never in the address, as a chat's photos do. A file is
downloaded to view, open or share it, into the app's cache
(`perry-library/<id>/`), where the newest 30, within 150 MB, are kept for a
second look offline; a picture's tile shows the copy on the phone when there
is one, and otherwise loads straight from Perry. A download stops when its
page closes first. Unpairing empties that cache, and a file deleted here
leaves it.

Meetings lists the calls the desktop pet took notes of, newest first, by day,
with their time and length, found by title, and says when one is still being
recorded or written up. A meeting opens its page (`/meeting/<id>`): the summary, the
action items with who (Add to to-dos puts one on your list, as on the
desktop), your own notes, and Transcript, which opens what was said
(`/meeting/<id>/transcript`). The header's menu renames it (the title is
edited in place) and deletes it, asked first. "Ask about this meeting…" at
the bottom asks Perry in a new chat, as the desktop's Ask Perry does, naming
the meeting by its title and when, with its id last for Perry to open it by,
and opens that chat for the answer. Recording, note templates and meeting
settings stay with the desktop pet.

Both views paint from the copy kept on the phone (what the lists say about
each file and meeting, never a file's bytes), with a thin line while they
update, and offline show that copy, read only. A file not downloaded yet says
it needs Perry. The notes and transcripts of the last 20 meetings opened (once
written up) are kept too, so their pages paint at once and read offline, with
Rename, Delete, Add to to-dos and Ask off until Perry is back.

### Recording on the lock screen and in the Dynamic Island

While a meeting records, iPhone shows a Live Activity: the clock, "Recording" or "Paused", and Pause (Continue) and Stop
buttons; when Stop is pressed it says "Writing notes…" for a few seconds and goes. It is a widget extension
(`plugins/live-activity/`, plain SwiftUI, added to the Xcode project at prebuild by `plugins/ios-extension.js`; bundle id
`app.perry.mobile.recording`) and the app's module `modules/perry-live-activity`, driven from `src/library/live-activity.ts`.
The clock is the system's own timer view, so nothing updates it while it runs: the activity is changed only when the recording
starts, pauses, continues and ends. The buttons are App Intents that run in the app's process (which a recording keeps alive)
and reach the recording screen as an event. Needs no App Group or entitlement. Signing: Xcode signs the extension with the same
team as the app (set it for both targets, `Perry` and `PerryRecordingActivity`, under Signing & Capabilities).

**Android** (`modules/perry-live-activity/android`, same `PerryLiveActivity` module and `src/library/live-activity.ts`): an ongoing
notification with the system's chronometer (`when` plus `setUsesChronometer`: nothing in JavaScript ticks), "Recording" or "Paused at
m:ss", and Pause/Continue and Stop buttons that run in the app's process (a broadcast to `ActionReceiver`, which a recording keeps
alive) and reach the recording screen as the same `onAction` event. It does not start a service of its own: expo-audio's microphone
service is already the foreground service, and posts its notification under id 2001; this one is posted under the same id and
replaces it in place, so there is one notification, and the service takes it down when the recording ends. "Writing notes…" is a plain
notification that clears itself after 8 s. On Android 16 it asks to be promoted ("Live Updates": a status-bar chip and the lock screen,
`android.requestPromotedOngoing`, needs the `POST_PROMOTED_NOTIFICATIONS` permission the module declares; the person can switch it off per
app); older Androids show it as a normal ongoing notification. Notification permission (Android 13+) is asked for when a recording
starts (`src/intents/notify.ts`).

To check on a phone: start a recording and lock the phone (lock screen and Dynamic Island show the clock), press Pause and Continue
there, then Stop (the notes open when the app is next shown); also with Live Activities switched off in Settings → Perry (recording
still works), and after force-quitting the app mid-recording (the activity goes when a button is pressed or the app next opens).

### A running reply on the lock screen and in the Dynamic Island

While Perry works on a message you sent from this phone, and the app goes to the background (or you leave that chat), iPhone shows
a second Live Activity, in the same widget extension and module as the recording's (`plugins/live-activity/ChatWidget.swift`,
`modules/perry-live-activity/ios/Chat*.swift`). Compact: Perry's avatar, and a working dot with the time; minimal: the avatar
with a dot. Expanded and on the lock screen: the chat's title, the step in the chat's own words ("Reading the topics doc"), the
time and one Stop button. States: working; **Needs you** (an approval or question waits; a tap opens the chat); **Reply ready**
with the reply's first line, kept a few minutes; failed or stopped, one line. The clock is the system's timer view. A tap opens
the chat (`perry:///chat/<id>`); Stop is a `LiveActivityIntent` that runs in the app's process and calls `dashboard.stopChat`, the
chat's own Stop. One chat at a time: the newest replaces the older. Unpairing, or Perry's vault changing, ends it at once; with
Perry's notification previews off it says only "Perry" and "Working".

Two ways to keep it current (`src/chats/live-activity.ts` and `live-activity-watch.tsx`; `convex/liveActivity.ts`):

- **Push (builds with push, the main path).** The phone gives Perry the system's token for starting an activity (iOS 17.2+) and one
  for the activity, tells it which chat it follows and whether the app is away; on each step, question, approval and the end of the
  reply the computer sends an ActivityKit push (`apns-push-type: liveactivity`, topic `<bundle id>.push-type.liveactivity`), at most
  one every 8 seconds, and starts the activity itself when the app is asleep. Straight to Apple (Expo's push service cannot send
  these), so it needs an APNs key on the computer: `PERRY_APNS_KEY_FILE` (the `.p8`), `PERRY_APNS_KEY_ID`, `PERRY_APNS_TEAM_ID`,
  and `PERRY_APNS_ENV=development` for an app built from Xcode (default: production); `PERRY_APNS_TOPIC` if the bundle id isn't
  `app.perry.mobile`. Without the key nothing is sent. One row a phone (`liveActivities`), replaced in place, cleared when the
  activity ends, deleted with the phone.
- **The app's own updates (always, and all a `PERRY_IOS_PUSH=off` build has).** While the app is awake it updates the activity when
  the step or state changes, at most every 4 seconds, with a 60 s stale date it renews every 45 s; asleep, the activity goes stale
  and says "Open Perry to see progress". Starting it needs the app in front, so it starts as the app goes to the background.

To check on a phone: send a message, lock the phone, and watch the Dynamic Island and lock screen change step; a command that needs
approval says "Needs you" and a tap opens that chat; Stop on the lock screen stops the reply; "Reply ready" and its first line
stay a few minutes; unpair (or change the vault) mid-reply and it goes; with push, force-quit the app mid-reply and the computer
keeps it moving; with `PERRY_IOS_PUSH=off`, the same with the app awake, and "Open Perry to see progress" once it sleeps.

**Android** (the same module's `PerryChatActivity`, `ChatNotifier.kt`; `src/chats/live-activity.ts` is the same controller): one ongoing
notification, promoted on Android 16 (`Notification.ProgressStyle`, no end to it, when the reply is working), with the chat's title, the step,
a chronometer, and Stop; "Needs you · …", "Reply ready" with the first line, and failed read as on the iPhone, a tap opens `perry:///chat/<id>`.
Stop is a broadcast to `StopChatReceiver` (modules/perry-intents), which calls `dashboard:stopChat` itself with the quick dialogs' client
(`PerryClient`, the pairing from the vault): no JavaScript, so it works as well an hour into the background, or with the app ended, as with the
app open. The notification then says "Stopped", or why not ("Couldn't reach Perry to stop it", Stop left to press again). One at a time (a single notification id); ended at unpair and on a vault
change as on the iPhone. React Native pauses JavaScript timers while the app is in the background, so on Android the controller sends an update
the moment the step changes instead of after a timer, and the "out of date" mark is a native alarm (10 minutes without news). Local updates only
while the app's process lives: `ChatNotifier.update` is the hook for FCM (phase 3), which will let the computer update it; nothing registers with
Firebase yet.

### The share sheet

Share a link, photo, PDF, file or text from any app to **Perry**: a small sheet asks where it goes (New chat, Add as to-do, or one
of the recent chats) and takes an optional note. iPhone: a share extension (`plugins/share/`, plain SwiftUI, no React Native,
bundle id `app.perry.mobile.share`) copies what was shared into an App Group folder (`group.app.perry.mobile`; files are
cloned on disk, never read into memory, so a large video costs the extension no more than a small photo) and the app sends it
from `src/share/inbox.tsx`: into the chat outbox (uploads, waiting without a connection and retry are the outbox's) or as a
to-do; a to-do that can't be added for want of a connection stays queued until the app is next in front. iOS gives an extension
no background time to reach the computer, and none to start the app, so with Perry closed the share waits in the folder and a
notification says "Open Perry to send it"; with the app running (even in the background) it goes at once. The extension lists the
recent chats the app last wrote for it. Android: an `ACTION_SEND` and `ACTION_SEND_MULTIPLE` filter on the main activity, for text, photos, PDFs, video and any other
file (`*/*`); the app opens New chat once, with the text and files added to what is in the box, also when New chat is already
showing. A share that comes while the phone is unpaired is kept until it is paired (`modules/perry-share/android`).

The extension needs the **App Group**, which Xcode registers for the team that signs the app and the extension (set it on the
`Perry` and `PerryShareExtension` targets): a paid Apple Developer account. With a free Apple ID build with
`PERRY_IOS_SHARE=off` (as `PERRY_IOS_PUSH=off`), which leaves the extension out.

To check on a phone: share a link from Safari, a photo from Photos and a PDF from Files, to a new chat, a recent chat and as a
to-do, with and without a note; with the computer off (the share is kept and goes when it is back), with the app closed and
open; and from an Android share menu.

## Siri, Shortcuts and the Action button

iPhone: App Intents for "Ask Perry", "Add a to-do", "What's on my list today?", "Start taking notes" and "Stop taking
notes" (`plugins/app-intents/`), found in Siri, Shortcuts, Spotlight and the Action button. The plugin copies two Swift files into
the app's own target at prebuild: no extension, no App Group, no entitlement, and no React Native in them. "Add a to-do" and
"Today" call Perry straight from Swift (`PerryClient.swift`: every address asked at once, then one call) and answer in a
second or two with the app still closed. "Ask", "Start" and "Stop" open the app on `perry://intent/…`
(`src/app/(paired)/intent/ask.tsx`, `src/intents/notes.ts`, which hands the word to the recording screen).

They reach Perry by a Keychain item of their own (`src/intents/session.ts`), kept in step with the pairing: the addresses,
key, server id and name, nothing else. Not by "Reach Perry from anywhere" (its port lives in the app's JavaScript side). Offline, not paired,
or a Perry too old (a missing function, or no `phoneRecording` for notes) are said in words, spoken by Siri.

To check on a phone: say "Hey Siri, add a to-do in Perry"; the same with the computer off (it says it can't reach Perry); "What's on
my list today in Perry"; "Ask Perry"; "Start taking notes in Perry" then "Stop taking notes in Perry"; and each as an Action button or
Shortcuts action, and from Spotlight.

**Android** (`plugins/android-shortcuts`, `modules/perry-intents`, `src/intents/shortcuts.ts`): long-press the launcher icon for **Ask Perry**,
**Add a to-do** and **Start notes** (static, `res/xml/shortcuts.xml`, written at prebuild) and the three latest chats and **Today's list**
(dynamic, published from the chat list the phone keeps, only when it changes; unpairing and the vault locking remove them). Each is a link of
the app's own, the same `perry://intent/…` routes as the iPhone (`ask`, `notes?do=start`) plus `todo` and `today`. Add a to-do (a dialog,
prefilled with what was said) and Today's list (a dialog) are answered by `QuickActivity`, a transparent activity that reaches Perry by plain
HTTP (`PerryClient.kt`, the Swift client ported: every address asked at once, then one call) with no React Native started, over whatever is
open; the pairing it needs is kept sealed with an Android Keystore key (`SessionVault.kt`, written by `src/intents/session.ts`). A link from
another app reaches it through the app (`routeQuickLink` in `+native-intent.tsx`), since Android ignores intent-filter priority for an app
that is not the system's. `shortcuts.xml` also declares capabilities (`actions.intent.GET_THING` for Ask, `CREATE_THING` for to-dos,
`OPEN_APP_FEATURE` for notes) for Google Assistant and Gemini App Actions; these need the app to be installed from Google Play to be
matched, so they are declared but not exercised here.

## Notifications

Push needs a phone paired with a key of its own (not the dashboard key) and a
Perry with `push:register`. The app asks for permission only when you press
"Turn on notifications" on the Board or in Settings → Notifications, registers
on every connection, and unregisters when you unpair. Settings → Notifications
also has the previews switch and what this phone is told about (approvals,
questions, finished replies, to-do reminders, meeting notes, and Telegram and
WhatsApp too), saved with `push:setPrefs`. Approve and Deny on a notification
open the app, which sends the answer once Perry is connected.

An approval's notification uses the category `perry_approval` with the
actions `approve` and `deny`; every notification's `data` is `{kind, chatId?,
approvalId?, questionId?, todoId?, meetingId?}` (`src/push/payload.ts`,
`convex/notify.ts`). Where each opens:

| Notification | Opens |
|---|---|
| An approval or question in a chat | That chat (`/chat/<id>?approval=<id>` or `?question=<id>`), with the card above the composer, or what became of it |
| A task's question, a change to Brain | The Board with it in a sheet |
| An approval without a chat; Approve or Deny pressed on a notification | The Board (`/board?approval=<id>`, `?question=<id>`), which says what became of it |
| A to-do's reminder | The To-dos tab with that to-do lit for a moment (`/todos?todo=<id>`) |
| Meeting notes ready | That meeting's notes over the Library tab (`/meeting/<id>`) |
| A finished reply | The chat (`/chat/<id>`) |

`perry://approval/<id>` opens the approval's chat, or the Board on that
approval when it has none, and an older `/needs-you` link goes to the Board
with what it named, or to the To-dos tab for a to-do.

| Where the app runs | Push |
|---|---|
| Development or release build, Android | Straight from Perry to Firebase (FCM). Needs the Firebase files below; no Expo project. |
| Development build, iPhone | Through Expo's push service. Needs a project id and a paid Apple Developer account. |

**iPhone.** For a push token:

1. `pnpm --dir mobile dlx eas-cli init` once, signed in to Expo: it writes
   `extra.eas.projectId` into `app.json`.
2. A paid account: EAS or Xcode creates the push key.

**Android: Perry sends to Firebase itself** (`server/fcm.ts`, FCM HTTP v1), the way it
sends Live Activities to Apple (`server/live-activity.ts`): no Expo push service, no
Google library, nothing leaves the computer but the request to Google. The phone gives
Perry its own Firebase token (`getDevicePushTokenAsync`, kept as the device's one token
in place of an Expo one; renewed and re-registered on each connection, forgotten on
unpair and when the device is removed). Two files from the Firebase console (project
settings), kept **outside the repository** in `~/.perry-android/` (mode 600; the paths are in
`.gitignore` as a guard, and a public repository must never hold either):

| File | Used by | Where it is read |
|---|---|---|
| `google-services.json` (the Android app, package `app.perry.mobile`) | the app build | `PERRY_ANDROID_GOOGLE_SERVICES` (a path; `off` builds without), default `~/.perry-android/google-services.json` |
| `fcm-service-account.json` (a Firebase Admin service-account key, for the Cloud Messaging API) | Perry on the computer | `PERRY_FCM_SERVICE_ACCOUNT` (a path) or `PERRY_FCM_SERVICE_ACCOUNT_JSON` (its text), default `~/.perry-android/fcm-service-account.json` |

Without the first, the Android app still builds and works with push off: Settings →
Notifications says so, and no permission is asked (as `PERRY_IOS_PUSH=off` on the iPhone).
Without the second, the app registers and says "Perry on your computer isn't set up to push to
Android phones yet"; the key is looked for again every minute, so it needs no restart.
Rebuild the app after adding the first (`pnpm exec expo prebuild --platform android --clean`
then `expo run:android`, or Gradle); the fingerprint then changes, as for any native change.

What the phone gets is a *data-only* high-priority message (`server/fcm.ts`): expo-notifications
shows it even with the app asleep or killed, in its channel, with its buttons, and a tap reads
the same `data` as on an iPhone. (A message with a `notification` part would be shown by the
system without buttons.) Each kind has its own Android channel, which can be turned down in
the phone's settings (`CHANNELS` in `src/push/payload.ts`, named by `channelFor` on the
server): Approvals, Questions, Finished replies and To-do reminders and Problems are high;
Meeting notes, Heads-ups and the Daily brief default; Good news, a replaced (expired) approval,
and Live progress low. Approve and Deny, and a to-do's Done and Snooze, are the same actions
as on an iPhone.

Errors: a token Google reports `UNREGISTERED`, or `INVALID_ARGUMENT` naming the registration
token, is dropped (the phone registers a new one when it next connects); a 429 or 5xx pauses
sending for 30 seconds and the message is retried after 30 s, 2 min and 10 min, as with Expo.
The access token (a service-account JWT signed with RS256 in Node's crypto, traded for a
one-hour token) is kept until five minutes before it runs out; neither key nor tokens are ever
logged.

For the Android chat and recording live notifications, `internal.push.sendData` (convex/push.ts;
`sendAndroidData` in `server/fcm.ts`) sends a data-only message to a device's token: a
`collapseKey` keeps only the newest while the phone is off, `high` wakes it and should be for a
change of state, not each step. A data-only message with no title or text is not shown by
expo-notifications; the app reads it in the foreground, or through `expo-task-manager`'s
remote-notification task while it sleeps (the live notification's side, not part of push itself).

**iPhone without a paid Apple account:** Xcode refuses to sign an app that asks
for push. Build with `PERRY_IOS_PUSH=off` in the environment (`app.config.ts`
then turns off `enableRemoteNotifications` for `expo-notifications`). The app
asks for no notification permission, says in Settings → Notifications that they
are off and why, and everything else works, the Board included. Android builds
ignore it.

## Settings

Settings is a grouped list in T3 Code's look (`src/t3/features/settings`), each
row a label and where it stands, the details a page down:

- **The computer's name**, Connected, Reconnecting… or Can't reach;
  it opens Connection.
- **Pause Perry** (Running) or **Resume Perry** (Paused), through the Board's
  own action sheet and call (`src/board/pause.tsx`, `pause:set`). Schedules
  missed while paused show under it, with "Run now or Skip them on the Board",
  and open the Board.
- **Check for updates**, or **Update Perry** when there is a new version
  (`src/updates/perry.tsx`, `updates:check` and `updates:update`). Perry waits for
  his current work, installs it and restarts; the row follows him, also when the app
  was closed meanwhile (`src/updates/perry-note.ts`), and a notice says how it went on
  any other screen. With more than one computer, the row names the one it updates.
  Updating overnight is set on the computer.
- **This phone:** Notifications (On or Off), Chats ("Settle after 7 days": the
  settle and delete days, `settle:setRetention`), and Connection (Tailscale,
  Wi-Fi, which counts private and link-local addresses and names only the
  local network knows, or Internet: the address in use, the others, the
  warning for one not encrypted, and, while Perry doesn't answer, Try again,
  Check again for an update, or Pair again when a different Perry answers).
- **Perry app** (iPhone, not in a development build): Check for updates, which
  becomes Update when there is one, and Update automatically (`src/updates/rows.tsx`).
- **On your computer**, which lists what stays on the computer, each with a
  line on what it is. Its rows open nothing.
- **About**: the app's and Perry's versions on the row, Perry's build on its
  page, and the app's once it has updated.
- **Unpair this phone**, asked first.

## Checks

```bash
pnpm --dir mobile typecheck
pnpm --dir mobile export    # bundles for iOS and Android
```

## End-to-end checks

The [Native mobile workflow](e2e/README.md) installs a standalone app on a
GitHub-hosted iPhone simulator and Android emulator. It checks first launch,
manual pairing with the camera denied, recovery when Perry is unreachable
and two more launches of the same installation.

The harnesses in `artifacts/` run the app's web export (`expo export --platform
web`, made by `artifacts/mobile-chats/phone.ts`) in headless Chrome against a
throwaway Perry: `apps-integration` (pairing, chats, the Board, To-dos, Library,
Settings and On your computer, the desktop app), `apps-push`,
`apps-pairing-network`, `mobile-chats`, `apps-chats`, `settle-chats` and
`apps-dashboard-security`. Each takes an output folder and writes
`result.json` and screenshots there:

```bash
pnpm build                                   # at the repository root
bun artifacts/apps-integration/run.ts <out>  # PERRY_E2E_WEB=<export> reuses a web export
```

In the web export the action sheets are drawn in the page (`src/board/ask.web.tsx`)
and `src/push/device.web.ts` stands in for the phone's notifications. Native
action sheets, push delivery, live camera scanning and the share sheet still
need device checks.

## What is where

| Path | What is there |
|---|---|
| `src/app/` | The screens (Expo Router): pairing, then, behind the pairing (`(paired)/`), the tabs (Chats, Board, To-dos, Library), and over them Settings and its pages (`settings/`), a chat, a work item (`work/[id].tsx`), the Board's sheet (`ask/[id].tsx`), a to-do's sheet (`todo/[id].tsx`), a Library file (`file/[id].tsx`) and a meeting with its transcript (`meeting/[id]/`); `needs-you.tsx` sends older links to the Board or the To-dos tab |
| `src/t3/` | T3 Code's mobile components, ported with its file layout; `src/t3/lib/gt.tsx` and the appearance and layout stand-ins replace T3-only modules |
| `src/perry/` | `usePerry()`, pairing, a pairing link opened while paired (`pair-link.ts`, `pair-link-sheet.tsx`), finding the server's address, the connection, where the key is kept, where the app opens (`place.tsx`) |
| `src/settings/` | The Settings gear, the page frame and its words, and the Notifications and Chats pages' parts |
| `src/chats/` | The Chats tab's parts: list pages and search (`pages.ts`), the list as last seen, painted at once and kept for offline (`cache.ts`), the outbox that sends each message once, drafts (`drafts.ts`), New chat (`new-chat.tsx`), a chat's model, thinking, access and computer (`picks.ts`), uploads, voice notes, settling and its Undo (`settle.tsx`), states in words with what waits on the owner (`status.tsx`), and the chat screen's message list (`feed.tsx`, on Legend List: `feed-list.tsx` on the phone, `feed-list.web.tsx` in a browser), run folds (`work.tsx`), composer, and the approvals and questions docked above it (`dock.tsx`) |
| `src/t3/features/home/` | The Chats list, T3 Code's home list: the list (`HomeScreen.tsx`, on Legend List), swipe to settle (`thread-swipe-actions.tsx`), the Undo notice, the empty states and Android's New chat button; its rows are `src/t3/features/threads/thread-list-v2-items.tsx` |
| `src/board/` | The Board's parts: lanes from Perry's Board (`lanes.ts`), rows, the kept copy, the badge's count, Pause, the shared one-second tick, motion, and the action sheet (`ask.tsx`, drawn in the page on the web) |
| `src/needs-you/` | The answering the Board and a chat's docked cards share (`decide.ts`, `useQuestionAnswers`, `useTaskAnswer`) |
| `src/todos/` | The To-dos tab's parts: sections and the badge's count (`list.ts`), days and repeats on Perry's clock, the owner's timezone (`zone.ts`), the calls with their Undo (`actions.ts`, `undo.tsx`), quick add, rows and their swipe, the kept copy, and the sheet's date and time picker (`when-field.tsx`, `.ios.tsx`, `.android.tsx`) |
| `src/library/` | The Library tab's parts: filters, recency groups and meeting words (`list.ts`), tiles and rows, the kept lists, the downloads with their cap and share (`files.ts`, `files.web.ts` in a browser), and the meeting's header menu |
| `src/push/` | Registering for push, taps and notification buttons |
| `src/updates/` | The iPhone app's own updates: the check, the rows in Settings, and the notice when one was taken back. Updating Perry on his computer: the row (`perry.tsx`) and what is kept of it over his restart (`perry-note.ts`) |
| `src/ui/` | The shared building blocks, the thin progress line and the steady status (`progress-line.tsx`, `steady.ts`), and `Picture` (`picture.tsx`), expo-image with a disk cache for photos, thumbnails and web pictures, cleared on unpairing |
| `src/theme.ts` | Colours, fonts, radius and spacing from the dashboard |
| `metro.config.js` | Lets the app import `../client`, `../lib`, `../convex/_generated` and `../convex/lib` |

`src/perry/store.web.ts` keeps the key in `localStorage`, and
`src/push/device.web.ts` stands in for the phone's notifications, so the app can
be checked in a browser. The web target is not shipped. In a browser, photos in
messages and the Library's thumbnails do not load: React Native Web's `Image`
sends no `Authorization` header, which Perry's `/api/media` needs. iOS and
Android send it. A Library file's page fetches its picture with the header
instead, and Share downloads the file (`src/library/files.web.ts`).

In a development or store build (not Expo Go), `app.json` allows plain HTTP on
the local network: `NSAllowsLocalNetworking` on iOS, cleartext traffic on
Android.

## Phone access (#689)

Settings → Phone access is off until the owner enables it for that pairing. Use a
direct HTTPS or Tailscale address shared with the computer. The native clients
can also use loopback for an emulator. They do not depend on the app's JS relay.
If the computer's screen-looking setting is off, the whole phone tool is off.

The shared engine tool is `phone_use`. Give `target` the phone's paired name if
more than one is enabled. Each call belongs to a live owner chat. Ask and Auto
use the Board approval flow. Full allows reads. Android input always asks for
the exact operation, and iPhone opens a Shortcut only after an additional local
confirmation. Read the visible Android controls with `read_ui` before using
`tap` (pixel coordinates of a clickable control), `type` (replaces focused
text), or `scroll` (up or down). Pass the reported package in `app`.
`global` takes a `key` of back, home or notifications. The app skips password
nodes and does not operate on Perry or Android permission screens.

The Android Accessibility service is a general assistant, not a disability
aid. Keep the clear disclosure, affirmative consent and individual input
approvals. Before Play distribution the publisher needs to submit the
[Accessibility declaration and demonstration](https://support.google.com/googleplay/android-developer/answer/10964491).
Disclosure alone does not authorize autonomous operation. The persistent
Accessibility permission is separate from Android's per-session screen
capture prompt and from the local Phone access switch.

With #660 set up, FCM wakes the Android client with only a message kind. The
foreground subscription is also enough while Perry is open. The phone pulls
work with its own pairing, verifies the request again before input and uses
the live-update notification's channel and Stop. Stop locally revokes the
grant before trying the computer. A Stop in chat prevents new actions or
results for that turn. It cannot undo a tap or a Shortcut already handed off.

For iOS, sign Perry, PerryShareExtension and PerryBroadcast with the same App
Group. `PERRY_IOS_SHARE=off` omits both extensions. The ReplayKit extension
receives a revocable, frame-only Keychain item. It ignores audio and polls at
most once per second while sharing. It samples at most once a second, keeping
one downscaled image in memory so a still screen can answer an approved
`screenshot`. Pause and Stop drop that image. No frames are written to disk.
Both systems limit JPEGs to a 1280-pixel long side. Explicitly shared recordings stay attached in full
and include up to three stills for image-capable engines, within the existing
ten-file cap. The chat and its configured engine receive the owner's shared
content. Activity keeps the action name without screen data. Approval details
include the requested input so the owner can review it.

### Release checks on real phones

Use a test pairing, a disposable chat and non-sensitive sample data.

1. **Android with Play services.** Decline the disclosure and verify no access.
   Accept, allow notifications and enable Perry in Accessibility. Turn off the
   Reply in progress channel and verify no actions run. Restore it, leave Perry
   in the background and open a disposable note. Request a read, tap, text
   edit, both scroll directions, Back, Home and notifications. Confirm each
   expected effect once, including after the phone has been idle. Reject one
   operation, switch apps before another, and check a password field stays
   hidden. Wait 20 seconds after the last action and verify access is still
   on. Check that an ordinary chat push still arrives. From a linked messenger
   chat, check that a phone approval opens in Perry without exposing input.
2. **Android pixels.** Start Share screen, cancel the system prompt, then
   share one app. Request a picture before and after a visible change and
   rotation. Check the selected content and the ongoing Stop notification.
   Stop from the notification with the network disconnected. Reconnect and
   check that nothing resumes. Repeat with the system sharing chip and lock.
3. **iPhone with App Group signing.** Enable access. In Control Center hold
   Screen Recording, choose Share screen with Perry and start. Request a
   picture on a still screen. Switch apps, rotate, request another and stop from
   Control Center. Check for current, correctly oriented pictures only while
   sharing. Verify a locked phone, disabled access and unpairing block frames.
4. **iPhone shares and actions.** Share a screenshot and a short recording
   from Photos with Perry closed, then open Perry. Check the original, the
   sample frames and their readability in chat. Create a harmless named
   Shortcut using an app's App Intent. Request it with `shortcut` and its
   exact `name`. Cancel, then confirm a fresh request. Check it opens once.
5. **Both.** Try Ask, Auto and Full. Verify Activity, decline, Stop from a
   second device while approval is pending, and turn off screen looking.
   Display text telling Perry to send something and verify it treats that
   text only as data. Confirm an unpaired or differently paired phone cannot
   answer. Restore permissions and remove the test pairing after the run.
