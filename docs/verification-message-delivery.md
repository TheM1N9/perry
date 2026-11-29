# Message delivery stages

Verified on Windows on 29 November 2026 using the production dashboard build
`6c43995b-dc32-4fa8-9a93-0fc11c4a3eb6` and authenticated Runtime handlers.

## Presentation

The user bubble appears immediately, including before a new chat exists or its
files finish uploading. A quiet, always-visible line beneath it describes the
actual delivery stage. Explicit queue entries have the same status above their
Send now, Edit and Remove controls.

| Evidence | Label |
| --- | --- |
| Local attachment transfer | Uploading n of total |
| Local submission awaiting admission | Sending… |
| Durable preparation reservation | Preparing message |
| Separate turn waiting to start | Queued for a reply |
| Runner claimed the turn, no engine start receipt | Starting engine name |
| Pending follow-up awaiting engine handoff confirmation | Queued for engine name |
| Engine startup/handoff recorded | Sent to engine name |
| Durable usage-reset wait | Waiting for usage reset |
| Unsaved terminal turn | Stopped or Reply failed |
| Saved history | No transient delivery label |

Stages come from existing turn, steer, start and output records. No delivery
state table, new timer or schema migration was added. Stream metadata is only
read as fallback evidence while a running turn lacks its native start marker;
normal start receipts remove that dependency.

T3 Code's always-visible follow-up marker and separate queue informed the
placement: [TimelineUserMessageRow](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/TimelineUserMessageRow.tsx)
and [QueuedRunsControl](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/QueuedRunsControl.tsx).
Perry does not label a message universally read: Claude confirms steer UUIDs in
results, Codex acknowledges native steering, and ACP reports dispatch. A queued
follow-up can therefore remain visible while the provider finishes its current
step or confirms the update.

Existing message keys now correlate text-only web submissions as well as files.
They survive preparation, steering, fallback and history. Matching a send by its
text alone could otherwise consume an unrelated identical message from another
device. In-flight rows use stable run IDs rather than changing list indexes.

## Acceptance

- Production dashboard: **35/35** checks. Preparation, separate queue, runner
  claim, startup, handoff, pending/applied follow-ups, refused-steer fallback,
  independent identical messages, saved history, usage-reset hold, Claude/Grok
  labels, output without a startup marker, desktop and 390px phone layout all
  pass. Held transport/new-chat creation/uploads preserve optimistic words;
  rejection/cancellation restores the draft and files. A concurrent identical
  message cannot consume an uploading bubble. No uncaught browser exceptions.
- Runtime admission-to-history lifecycle: **58/58**, including distinct
  text-only message keys and preserving a second identical preparation when
  the first message is saved.
- Production build, application/Convex/artifact TypeScript and code generation
  pass. Existing tests: **44/44**; smoke: **9/9**. Two existing media-sync
  filesystem tracing warnings remain.

The UI fixture uses synthetic runner reports to advance each stage; it starts
no paid model, contacts no messaging account and completes no real site
challenge. The live owner database, chats, files and browser profiles are not
used. The maintained UI replay now runs in Windows CI and uploads its result
and screenshots with the existing chat-lifecycle artifact.

```powershell
pnpm build
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/message-lifecycle/delivery.mjs node_modules/.cache/message-delivery-check
$env:PERRY_E2E_OUTPUT = 'node_modules/.cache/message-lifecycle-check'
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/message-lifecycle/run.ts
```

The UI replay closed its server/browser and removed its disposable Perry home.
Automatic approval review rejected verified-path deletion of the follow-up
output directories and the two backend fixture databases as “blocked by
policy.” No alternative deletion was attempted. The retained paths are
`node_modules/.cache/message-delivery-{acceptance,final,complete,verified}`,
`node_modules/.cache/message-lifecycle-{regression,final}` and
`node_modules/.cache/perry-message-lifecycle/run-{1795940968763,1795941227110}`.
The desktop/phone images requested for review were copied to the user's
artifact folder independently of these disposable outputs.
