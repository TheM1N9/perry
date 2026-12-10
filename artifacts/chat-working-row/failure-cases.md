# How the working row could fail

Written before the harness. Each line is something `run.ts` looks for, or why it does not.

1. The message being replied to still says its stage under its bubble, so the stage shows twice.
2. Nothing shows where the reply will be between pressing Send and the run being listed (the old empty gap).
3. The header changes between "Working for 3s" before the turn and LiveWork's own header after it: a different
   element, a different height, or seconds that go backwards or restart (from the send time to the run's start).
4. The header ticks from the wrong moment: from the run's start rather than the send, or counts a slot wait after
   the slot frees (the existing `queuedChatWaitsThenTimesFromZero` rule).
5. The row names the wrong engine, or shows the generic bot icon when the chat's engine is known.
6. Two live regions announce the stage (the row and a marker under the bubble), or none does.
7. A follow-up sent while a reply runs loses its own marker ("Queued for …", "Queued for a reply"), or its marker is
   hidden because it is mistaken for the message being replied to.
8. A message that failed to send shows a working row for a reply that will never come, or loses Retry / Edit.
9. "Sent to …" ticks still sit under earlier messages.
10. A stopped or failed reply loses its own row, or a "Reply failed" / "Stopped" label under the bubble repeats it.
11. The shimmer still runs with reduced motion on.
12. At 390px the row or header overflows sideways; in dark mode the engine's mark or the label cannot be read.
13. The page logs errors (a render loop from the set-during-render origin state would show here).
14. Timers: every header ticks from the shared second (`tickText`), so nothing new holds a timer. The harness does not
    measure this; the review does (no new `setInterval`, listener or observer is added).
