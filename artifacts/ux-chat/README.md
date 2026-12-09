# The dashboard chat, end to end

An on-demand check of the chat screen (`components/dashboard/chat/*`): a fresh production Perry (temporary
`PERRY_HOME`, a spare port, the real runner driving the fake Grok agent from `../engine-acp/fake-agent.ts`, one
reply at a time with `PERRY_MAX_TURNS=1`) and the dashboard in headless Chrome. No model is called.

```bash
pnpm build
bun artifacts/ux-chat/run.ts /tmp/ux-chat                       # everything, labelled "after"
bun artifacts/ux-chat/run.ts /tmp/ux-chat-before --only perf --label before   # on a build of the code before
```

`PERRY_E2E_BROWSER=/usr/bin/google-chrome` on Linux. The output folder gets `result.json` (each check and what it
saw), `perf-<label>.json` (every sample of the streaming run) and a screenshot per state. The exit code of the
harness's `finish` is the verdict: `passed` is true only when every check passed.

## What it checks

1. `markdownBlocksMatchOneParse` (in-process, `markdown-parity.tsx`): the streamed reply rendered block by block is
   the same HTML as one parse of the whole text, at every cut point of the cases that tie blocks together (lists with
   blank lines, fences with blank lines, indented code, quotes, setext headings, tables, link definitions, footnotes,
   HTML comments) and every 97th character of a 20,000-character reply; the incremental block cache cuts where a
   whole scan does. `markdownTickCost`: parse and render work for one tick at 100,000 characters, whole versus
   incremental.
2. `streamLongReply`: `MARKDOWN 100000 40` (a fake-agent reply of headings, prose, lists, code and tables, 40
   characters every 20 ms: slower than the reveal's 2,300 a second, so the live view shows all of it) typed and sent
   in the open chat. Every half second it samples the live words' shown length, the number of streamed commits (a
   MutationObserver on those words only, not the running timers) and Chrome's `TaskDuration`, `ScriptDuration`,
   `LayoutDuration` and `RecalcStyleDuration` (DevTools `Performance.getMetrics`). Per-tick figures are the time
   between the first and last sample in a share of the reply (the first 10%, the last 20%) over the commits between
   them. Long animation frames and layout shifts come from `PerformanceObserver`. `streamStaysUnderTwoMsPerTick`
   (script time per tick under 2 ms in the last 20%, no long frames; layout, style and the whole task time are
   reported beside it) and `noLayoutShiftWhileStreaming` (CLS ≤ 0.01, the reply shown once, and the page following it
   to its end) judge it.
3. `emptyNewChatHasSuggestions`, `loadingSkeletonShapedLikeMessages` (1.5 s of added latency, so the skeleton stays
   long enough to see).
4. `doubleEnterSendsOnce`: Enter pressed twice; one message on the server and one on screen.
5. `draftSurvivesSwitchAndReload`: words typed and a file attached, another chat opened and this one again, then
   the page reloaded; both are still there.
6. `upArrowEditsLastMessage`: with the timeline rail beside the chat, Up in the empty composer opens the editor on your
   last message; Escape closes it. `escapeStopsTheReply` runs with the rail too.
7. `scrollAnchoring`: at the end while a reply streams; a wheel up releases it and the page stays put while the reply
   grows, with "Jump to latest"; the button goes back to the end; a place mid-history is kept across switching chats
   (the same words at the same height).
8. `escapeStopsTheReply`: Escape in the composer stops a streaming reply; the timeline says "Stopped" with Retry.
9. `failedTurnHasRetry` (`REJECT`), `approvalWaitIsShown` (`RUN …` under Ask access).
10. `queuedChatWaitsThenTimesFromZero`: one chat holds the only slot (`LINGER 60`); another chat's message says
    "Waiting for a free slot" in its header and where the reply will be; once the first stops, the header's working
    time starts at 0–3 s, not at the time since it was sent.
11. `offlineSendThenReconnectNoDuplicate`: the browser offline (DevTools network emulation), the composer says
    "Offline. Showing what Perry had at …"; a message sent meanwhile stays in the chat as not sent yet; back online it
    goes by itself, once. `lostAnswerResendIsMatched`: the server takes a send but its answer is cut off twice
    (DevTools `Fetch` at the response stage); the page asks again with the same request id and checks its receipt:
    one message.
12. `veryLongContentFits`: a 3,000-character message with an unbroken 640-character word scrolls nothing sideways.

## A chat's agents

`bun artifacts/ux-chat/agents.ts /tmp/ux-agents` is a run of its own, with a Perry of its own: a chat with every kind of
agent it can have (a sub-agent of the engine's own, told to Perry as the runner tells it; background tasks with a chat
of their own that finish, fail, ask, stream and wait for an approval; a task tracked in the chat's own turn; an agent
with nothing recorded), each opened from the chat. It checks that a click opens the agent's tab in the chat's panel and
leaves the address, the place in the chat and the draft alone; that each agent has one tab, kept per chat and over a
reload, at most twelve, and said to be deleted when it is; that a tab updates while its agent works, and answers,
updates, approves, retries and stops it; that Cmd or Ctrl+click and a middle click stay links; that Enter, the arrow keys,
Delete and Escape work and focus returns to the row; that Escape in the panel leaves the chat's reply going, and in the
chat still stops it; that an update stays with its task, edited or stopped; that nothing jumps as a tab loads; and the panel in a narrow window and on a phone, light and dark.
`--label before` only photographs where a click goes on a build of the code before.

## Before and after

The before numbers come from the same run on a build of `origin/main` before this change (`--only perf --label
before`), on the same machine. Only the app code differs; the fake agent's `MARKDOWN` command and this check are
the same in both runs.
