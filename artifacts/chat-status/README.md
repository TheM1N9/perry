# Chat status labels in the sidebar

An on-demand check that every chat state reads at a glance in the dashboard's
sidebar, with no hover. One fresh production Perry (temporary `PERRY_HOME`, a
spare port, the real runner driving the fake Grok agent from
`../engine-acp/fake-agent.ts`) and the dashboard in headless Chrome. No model
is called.

```bash
pnpm build
PERRY_E2E_BROWSER=/usr/bin/google-chrome bun artifacts/chat-status/run.ts /tmp/perry-chat-status
```

The output folder gets `result.json` (each check and what it saw) and the
sidebar photographed alone: `sidebar-{light,dark}-{default,narrow}.png`
(16rem and 12rem wide) and `sidebar-after-approval.png`. The exit code is 0
only when every check passed.

## The chats, made through the backend

| Chat | Sent | State |
| --- | --- | --- |
| Idle and read | a plain message, then `markChatSeen` | idle, read: no label |
| Finished, not opened | a plain message | Done |
| Failed reply | `REJECT …` | Failed |
| Needs approval | `RUN echo …` with supervised access | Needs you |
| A very long title… | `LINGER 900` | working, with its time |
| Project chat (in "Website launch") | `REJECT …` | the closed folder says Failed |

## The checks

1. `chatsInEveryState`: `dashboard:listChats` reports each state, and the
   working chat carries `workingSince`.
2. `labelsReadAtAGlance`: each row's label (`[data-status]`) has the right
   state and words, is whole, sits inside the row and right of the title; the
   long title truncates instead. The project keeps its folder icon and says
   Failed; the desktop pet's row says Off.
3. `theTimeRuns`: the working chat's time moves on by itself.
4. `lightAndDarkAtTwoWidths`: the same holds in light and dark at both widths,
   photographed.
5. `reducedMotion`: the spinner turns, and stops turning with reduced motion.
6. `noLayoutShiftWhenAStateFlips`: approving the request turns Needs you into
   Done without the row's height or the title's place changing.
7. `openingItClearsDone`: opening the finished chat clears its Done.
8. `detailsAndHeaderAgree`: the open chat's header shows the same label.
