# Agent rows in the chat

An on-demand check that each agent a chat launches shows as its own row in the chat, the way T3 Code shows a
subagent. Each row has the engine's mark in a round avatar with a status dot, the title, the status word, the
elapsed time and a chevron. The check runs one throwaway production Perry (temporary `PERRY_HOME`, a spare port,
the real runner driving the fake Grok agent from `../engine-acp/fake-agent.ts`) and the dashboard in headless
Chrome, through synthetic DevTools input only. No model is called.

```bash
pnpm build
PERRY_E2E_BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" bun artifacts/chat-agent-cards/run.ts <outDir>
```

`<outDir>` gets `result.json` and the screenshots. `screens/` holds the run that went with the pull request. The exit code
is 0 only when every check passed. The temporary home and the fake engine's world are deleted at the end.

## The chat

1. Turn 1: Perry queues two background tasks, each with a chat of its own (`queue_task`). One finishes
   (Completed) and one fails (Failed).
2. Turn 2, still running: the engine launches two sub-agents of its own, reported the way the runner reports
   them (`codex:traceTurn`). One step comes before them and one after.
3. Then one sub-agent finishes and the other is stopped, the turn is stopped, and the page is reloaded.

## The checks, and what each would catch

| Check | Fails when |
| --- | --- |
| `everyAgentIsARowInTheChat` | an agent has no row, has two, sits inside a folded group of steps, or is off screen until something is opened |
| `eachRowReadsLikeT3s` | the row shows more than title, state word and time (such as the last words it said), the dot has the wrong tone, or the spoken label isn't "Open Grok Build agent: <title>, <state>, N seconds" |
| `rowsSitWhereTheyWereLaunched` | the rows are not between the step before the launch and the step after it |
| `theTimeRunsOnOneClock` | the running row's time or spoken label stays still |
| `runningDotPulsesUnlessReducedMotion` | the running dot doesn't pulse, or still pulses with reduced motion |
| `rowOpensTheAgentInThePanel` | a click doesn't open the agent's tab in the side panel, or it leaves the chat |
| `oneFinishedOneStopped` | an ended sub-agent keeps saying Running, or its dot does not change |
| `theRowsStayAfterTheTurnAndAReload` | the rows go once the turn ends or the page reloads |
| `noPageErrors` | the page logs an error |

Screenshots: `running-*`, `ended-light-wide`, `opened-in-panel` and `after-reload-*`, each in light and dark at
1280 px and 390 px.

## Phone

`--phone` keeps Perry up after the dashboard checks. A new turn launches one more running agent, and
`<outDir>/phone-pair.json` holds a `perry://pair` link with Perry's loopback address. Open that link in the app on
an iOS Simulator with the T3 device tools (`agent-device open <bundle> <link>`). The run ends once
`<outDir>/phone-done` exists.

On the run for this change, the Simulator's installed Perry dev build could not save the pairing. iOS answered
"A required entitlement is not present" when the app wrote to the keychain. So no Simulator screenshot of the
phone row comes with it; that needs a dev build signed with its keychain entitlement.
