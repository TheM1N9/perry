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
- Runtime admission-to-history lifecycle: **63/63**, including distinct
  text-only message keys and preserving a second identical preparation when
  the first message is saved. Runner handoff, steering, refused-steer fallback
  and usage-reset continuations exclude the internal marker while retaining
  stored keys, file references and the owner's nonterminal marker examples.
- Windows production dashboard model recovery: **8/8** after reproducing the
  same timeout as CI before the fix. The owner selects a valid replacement,
  submits once, receives the exact reply from the real SDK/fake provider, and
  keeps the selected model. Production build:
  `861c8eb2-3f5c-4beb-b5c4-173aa4271481`.
- Shared browser dashboard acceptance: **37/37** in both slowed-animation and
  reduced-motion journeys on build `27648a22-2871-440c-91c4-965daec90470`.
  Each removed its disposable home. The slowed dialog measured 42.68px during
  opening and exactly 44px after native animation completion.
- Production build, application/Convex/artifact TypeScript and code generation
  pass. Existing tests: **44/44**; smoke: **9/9**. Two existing media-sync
  filesystem tracing warnings remain.

The UI fixture uses synthetic runner reports to advance each stage; it starts
no paid model, contacts no messaging account and completes no real site
challenge. The live owner database, chats, files and browser profiles are not
used. The maintained UI replay now runs in Windows CI and uploads its result
and screenshots with the existing chat-lifecycle artifact.

The Windows model-recovery replay exposed an internal correlation marker
reaching the engine as part of the owner's prompt. The failure reproduced both
in the production dashboard journey and at the authenticated runner handoff.
The server now removes that terminal marker from initial and steered engine
input; the database retains it for message reconciliation and saved files.
The fake provider's exact-input parser and the original recovery assertions
remain unchanged. CI also avoids uploading task-browser artifacts when that
journey was skipped after an earlier failure.
Before/after reports and inspected screenshots are preserved outside the
repository in `perry-pr399-ci-20261129`.

The subsequent Windows run passed model recovery and reached the shared browser
dashboard journey, where the Connect Chrome touch-target check raced the
dialog's opening scale. The same native-animation readiness correction as
PR #398 is included here: wait for Base UI's starting style and native
animations to finish, then retain the exact 44px requirement. CI slows that
dialog's animation to 0.1 playback speed to keep the race exercised. The replay
records opening and settled dimensions and waits before reopened-dialog
screenshots. Branch-specific reports and screenshots are preserved outside
the repository in `perry-pr399-dialog-20261129`.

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

The CI follow-up also hit that cleanup rejection. Its retained cache outputs
are `pr399-windows-ci`, `pr399-prompt-{before,after}`,
`pr399-model-recovery-{before,after}` and `pr399-delivery-final`;
backend fixture databases remain under
`perry-message-lifecycle/run-{1795942917203,1795942973404}`. The two closed
viewer profiles are `W:/motionclip-storage-513/temp/perry-e2e-profile-vZafaZ`
and `W:/motionclip-storage-513/temp/perry-e2e-profile-jdta9p`. No Chrome process
referenced either profile before the rejected removal, and no alternate
deletion mechanism was attempted.
