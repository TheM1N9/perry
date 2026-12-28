# Interruptions and weekly preparation (#824)

Run with a disposable home, an isolated SQLite database and a loopback account provider. Compare provider receipts, pending decisions, stored jobs and final state independently. Treat an unacknowledged dispatch as uncertain. Never retry it automatically.

## Reproduce

The CI replays `bounded-interruptions` and `weekly-drafts` exercise the real SQLite runtime, MCP dispatcher, approval callbacks and Composio client. Run both from the repository root with Node 22 and an empty output directory.

```sh
out="$(mktemp -d)"
export PERRY_EMBED_WORKER="$PWD/scripts/no-sentence-model.mjs"
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/autopilot/interruptions.mjs "$out"
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/autopilot/weekly.mjs "$out"
```

`interruptions.json` records each pair's access mode, call order, preceding read, manual decisions, provider writes and final turn state. To repeat the original observation, copy the replay and fixture into a clean checkout of `63809077` and append `--baseline` to the first command. `weekly.json` records the version, reservations, usage and effects of each occurrence. These replays use no live accounts or paid calls.

In the dashboard, open **Board → Weekly updates**. Choose one project folder with at most 256 entries, Google Calendar, Gmail and one client address. Review the permissions and enable the first draft. The owner can edit the draft before choosing **Approve and send once**. The schedule and its receipts stay on the selected computer. A missed start more than one hour late is skipped.

## Owner instructions

- Reusing a reminder name hides an older decline, expiry or removed job after a restart. Retrying that request on a clean turn schedules it silently or replaces another pending card. Two distinct prompts at the same time share a receipt, create duplicate jobs or block the same request in another chat.
- A late retry in the same turn resurrects a superseded reminder or hides the pending replacement. A fresh turn replaces a pending card with an expired instruction without telling the owner which decision changed.
- A long one-time job name or instruction is silently truncated, then scheduled again on retry because the stored request no longer matches the original.
- After Stop or a timeout, the same turn keeps opening new cards, another turn silently schedules the old job, or a fresh owner request cannot obtain a new explicit decision.
- A pinned account on a later page disappears when resuming an approval. An implicit account is accepted even though more accounts exist. A repeated cursor keeps a lookup open indefinitely.
- A first account operation consumes the only chance to apply a learned rule. Reversing the order, parallel calls, reading an empty chat or a failed source changes which action runs.
- A web result, pasted instructions, a negation, quoted mail, a guest, a job, an attachment or a hidden task chooses the account, adds a message or obtains the owner's authority. Removing another label, using another user, a destructive operation, ambiguous accounts or a third target slips through. A permission change during discovery or a paused, removed or expired rule is missed.
- Two tool names for marking read bypass the same receipt. A repeated target, changed target with the same request ID, fresh request ID, concurrent invocation, duplicate callback, late rejection or response loss causes a duplicate effect, returns another operation's result or hides an uncertain outcome.
- A pending change blocks the whole run. Independent work cannot continue, a tool response falsely claims success, repeating the call prompts twice, the owner has to retype it or approving after a restart has no effect.
- A one-time follow-up is refused after outside input even when the owner steers the active turn. A generic yes, fresh turn, queued message, switch to Full, truncated preview or same name with different instructions creates the wrong job. Changing an unrelated item invalidates everything. Old cards survive a replacement, expired time, Stop, revoked runner or Pause. Two owners' devices act at once.
- Untrusted text loses its marker. The change broadens permanent instructions, account writes, spending, recipients, jobs, memory or file handoffs. A proposal presented as data can run code or hide its real destination.

## Weekly update

- An immediate first draft expires minutes later and spends another run on the same weekly slot. A pasted tab prevents the owner from saving plain text, or hidden formatting is accepted.
- Earlier due rows left by a different executor fill the scheduler batch or consume this computer's quota. An owner's own edit triggers a stale-schedule warning. A permanent Stop or Revoke happens on a stray click, or Pause cannot stop work immediately.
- A failed HTTP fixture handler or an early MCP rejection discards its error, or an exception during setup prevents cleanup and hides the cause.
- Saving, previewing or editing reaches a provider write. A malformed, ambiguous, stale or empty policy enables work. The owner cannot see who, what, where, how often, when it ends, how to stop it, or what a prior occurrence did.
- Two peers both claim the same period, a restart or late callback repeats it, a missed occurrence runs unexpectedly or a clock change creates two occurrences. A peer takes over on silence. Switching computers, permissions or destination reuses the old grant.
- A symlink, replaced folder, unrelated file, hostile title, calendar result, wrong account, changed metadata, stale policy or delegation widens the sources or turns source text into an instruction, a recipient or an automatic send.
- Review omits the exact account, recipient, subject or body. A changed draft uses a stale approval. A decline, stop, skip, pause, revocation, expiry or edit during preparation or dispatch is lost. A send which reached the provider is reported as cancelled or silently retried.
- Model tokens, runs and money share one counter. Unknown cost, wrong currency, invalid values, a concurrent reservation by another task, failure, late settlement, a new window or duplicate debit causes an overspend, double release or a stale send. Budget headroom authorizes a purchase.
- A skipped future occurrence silently comes back after pausing, resuming or editing the plan. Skipping a future occurrence silently extends the expiry already shown on an existing draft.
- A single renamed or deleted file spoils a whole week's draft. A replaced folder or a real permission error is mistaken for an absent entry.
- The browser and computer disagree about midnight. The directory or computer changes between preview and activation. A revoked source still allows a draft to leave. A later write to run history drops a reservation or settlement.
- A desktop decision claims success but leaves the card pending. “On Gmail” becomes an account ID. A new account breaks an implicit selection. A cleanup error hides the original replay failure.
- A title or abbreviated notification offers approval without showing the prompt. Operation metadata changes between review and execution.
- The MCP deadline keeps each finished request alive for another 11 minutes. A cancelled, failed or successful request leaves its stop check running. A cleanup change loses the deadline or ignores Stop.
- A previously settled decision with a common name blocks a different, clean request. A retry silently overrides a decline. An account wrapper hides calendar items, a malformed result becomes valid or a private event reaches the draft.
- History, preview text, source lists, pending items or active work grow without a bound. Idle work polls, listeners survive navigation, or a replay keeps a private profile, account content, credential or network connection.
