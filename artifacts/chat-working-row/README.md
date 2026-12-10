# The reply's working row

T3 Code shows the status of a message you just sent where its reply will be: "Working for 12s" over a thin divider, then
the engine's mark and "Connecting to Claude". Perry printed that status as a small line under your own bubble
("Starting Claude", "Sent to Claude"). It now shows it the way T3 does.

- `ReplyInProgress` (`components/dashboard/chat/message.tsx`) shows `LiveWork`'s header from the moment you send, timed
  from the send, with a row under it: the chat's engine's mark (`ProviderIcon`) and the stage in T3's words. The stages
  are "Sending…", "Uploading 1 of 3", "Preparing your message", "Transcribing your voice note", "Queued for Grok Build",
  "Connecting to Grok Build", "Waiting for a free slot" and "Waiting for Grok Build's usage to reset". It is the one
  `role="status"` for the stage. The header is the same element before and after the turn begins, so it carries on into
  the steps without a jump. While the reply waits on something outside it (a free slot, a usage reset), the header says
  "Waiting for" and the caret and shimmer stop.
- The message being replied to says nothing under its bubble. A follow-up sent while a reply runs keeps its own marker
  ("Queued for Grok Build", then "Added to the reply"), and a queued message in Up next keeps its own. A message that
  could not be sent keeps Retry, Edit and Discard. "Sent to …" ticks and the "Stopped" / "Reply failed" labels under
  bubbles are gone: the reply, `Interrupted` and the error card already say it.
- A reply held for a usage reset now shows the same row, with the steps it took and the words it wrote before the limit.
  The note at the end of the timeline still says when it resumes, and still has Stop.

## How it was checked

`run.ts` (removed after the run, see git history) started a throwaway production Perry with the real runner driving the
fake Grok agent (`artifacts/engine-acp/fake-agent.ts`), one reply at a time, and drove the dashboard in headless Chrome.
For the run, the fake agent took a `slow-session` option that held "Connecting" for 8 s. It reproduced:

1. sending (the send's answer held back with DevTools `Fetch`);
2. connecting, with the header sampled every 200 ms from the send to the first words;
3. the reply working;
4. queued and 5. waiting for a free slot (another chat holding the only slot);
6. a running reply with a follow-up;
7. held for a usage reset;
8. a failed send (the browser offline);
9. stopped and 10. failed replies.

Each state is photographed in light and dark, at 1280px and 390px (`<n>-<state>-<look>.png`). `before/` is the same run
on a build of `origin/main` (444536e2) and only photographs. `after/` also runs the checks written in
`failure-cases.md` first; `after/result.json` has every check and what it saw. All 16 passed:

- `headerNeverJumps`: one element throughout, read as 0, 1, … 11 s. Before, the header went from 1 s back to <1 s when
  the turn was queued.
- `nothingUnderTheBubbleMeanwhile`: no marker under the bubble at any sample. Before, the bubble said sending, preparing,
  queued, starting, then sent.
- `shimmerRespectsReducedMotion`: the shimmer's animation is `none` with reduced motion.
- `slotWaitNotCountedAfter`: the existing rule, kept. Once a slot frees, the working time starts near 0.
- `nothingScrollsSidewaysAt390` and `noPageErrors`.

To repeat it, restore `run.ts` and the fake agent's `slow-session` from git history, then:

```bash
pnpm build
PERRY_E2E_BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" bun artifacts/chat-working-row/run.ts /tmp/cwr/after
```

The engine in these photographs is the fake Grok agent ("Grok Build" and its mark). Claude's chats show Claude's
asterisk and "Connecting to Claude Code".
