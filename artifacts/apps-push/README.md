# Push to the phone, and Needs you

An on-demand check of the apps plan's push edge cases (E40–E48) and what is
pushed (C10–C11): one fresh production Perry (temporary `PERRY_HOME`, a spare
port, the real runner driving the fake Grok agent), the phone app's Expo web
export in headless Chrome, a stand-in for Expo's push service and a stand-in
for Telegram, both on loopback. No model is called, nothing reaches Expo,
Apple, Google or Telegram, and no display is needed.

```bash
pnpm build
pnpm --dir mobile install
bun artifacts/apps-push/run.ts /tmp/perry-apps-push     # about 12 minutes; E48 waits out the real 2-minute rules
```

The output folder gets `result.json` (each check, what it saw, every push and
Telegram message that went out) and screenshots. The exit code is 0 only when
every check passed. `PERRY_E2E_ONLY=E46,E48` runs pairing and only the checks
whose names start with those, for a quicker look at a few; `PERRY_E2E_WEB`
reuses an earlier web export.

## What stands in for what

- **Expo.** `PERRY_EXPO_PUSH_URL` points Perry at a server that records each
  message and answers with tickets. It can answer a token with
  `DeviceNotRegistered`, in the ticket or in the later receipt
  (`PERRY_EXPO_RECEIPT_MS` makes "later" two seconds).
- **The phone's notifications.** `mobile/src/push/device.web.ts`
  (`window.__perryPhone`): the check sets the permission, the token the phone
  would give (none for a build that can't have push), what is in the
  notification list, and taps a notification or its Approve button.
- **Telegram.** `TELEGRAM_API_BASE` points at a server that records what is
  sent, and the install is claimed by a Telegram owner, to see what push
  replaces there.
- **A desktop app.** A device paired by code as a desktop, calling
  `push:active` as its window (the dashboard) does while the owner uses it.
- **A meeting's write-up.** The fake Grok has no quick turns, so the check
  claims and finishes the notes with the runner's token, as a runner would.

## The checks

1. `pairAndRegister`: paired by code; the token registered.
2. `E41_registeredOnEachLaunchDedupedByToken`: each launch registers again and
   still one row; a new token replaces the old; a second phone registering the
   same token takes it, and the first takes it back on its next launch.
3. `C11_approvalPushed`: category `perry_approval`, collapse id per approval,
   thread per chat, high priority, never the command, nothing on Telegram.
4. `E45_answeredElsewhereSaysWho`: answered in the dashboard, tapping the
   notification and its Approve button say "Already answered from the
   dashboard: approved."; answered in the desktop app, "in the desktop app".
5. `C11_questionPushed_E47_secretHidden`: the question's preview with the saved
   secret hidden, at most 140 characters, not sent to Telegram.
6. `C11_slowReplyPushedCollapsedPerChat`: a reply over 20 s in a chat nobody is
   looking at is pushed, titled with the chat; a second one in the same chat
   has the same collapse id; a quick reply and a slow one in the chat open on
   the phone are not pushed.
7. `C11_todoReminderPushed` (not sent to Telegram) and
   `C11_meetingNotesPushed`.
8. `E47_previewsOffHidesEverything`: the previews switch off; a question and a
   to-do say only "Perry has a question" / "To-do due" and "Open Perry…", and
   `data` holds only ids.
9. `E42_deviceNotRegisteredDeletesToken`: in the ticket, then in the receipt;
   each time the phone's next launch registers again.
10. `E44_onePerItemQuietHoursDailyLimit`: an item asked again is not pushed
    again; in quiet hours an approval waits and goes once they end, while a due
    to-do goes at once; past the daily limit it waits until the limit is
    lifted; each went once.
11. `E46_expiredNotificationReplaced`: expiry sends "Approval expired" with the
    same collapse id, passive and without buttons; the open app takes the old
    one out of the list; tapping it says it expired.
12. `E40_refusedBannerNeedsYouStillWorks`: refused, Needs you shows the banner
    and "Open phone settings", the token is unregistered, an approval still
    shows there and nothing is pushed; not asked yet, "Turn on notifications"
    registers.
13. `E43_noPushBuildSaysWhy`: a build with no token to give (as an iPhone app
    built with `PERRY_IOS_PUSH=off`) asks for nothing, keeps no token, and
    Settings says why and that Needs you still works.
14. `C11_pushReplacesTelegramUnlessBoth`: escalating an approval to Telegram
    sends nothing there while push works; with "Telegram and WhatsApp too" on,
    the approval and a to-do go to both.
15. `E48_quietWhileAtTheDesk`: with the desktop app in use, an approval is
    pushed only after its 2 minutes, a question waits until the desk has been
    idle 2 minutes, and a slow reply is never pushed.
16. `noUncaughtPageErrors`.

Not checked here: delivery through Apple or Google, a notification shown by a
real phone, the iPhone build without a paid Apple account, and Expo Go.
