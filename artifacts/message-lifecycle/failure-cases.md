# Message lifecycle failure inventory

Recorded before implementation and the E2E harness.

## Per-message delivery stages

- Local send/upload/preparation looks delivered before the server or engine
  accepts it; optimistic words vanish while a new chat or files are created.
- A preparation, durable queue, claimed turn and pending steer all display the
  same state, or a pending follow-up has no status beneath its bubble. A
  message sent into a running reply is the exception (#650): it says nothing,
  sits where it was sent, and goes below the reply only when the engine read
  it after that reply (`late`); a refused one is its own queued turn.
- Claude's pending native inbox is reported as read; Codex acceptance or ACP
  dispatch is incorrectly advertised as a universal read receipt.
- Running engine output arrives without a start marker and the label remains
  stuck on startup. Terminal errors/stops retain a queued or sending label.
- A rejected steer falls back to a separate queued turn and appears twice,
  changes order, or loses its stage. Identical message text shares one status.
- A preceding pending message disappears and index-based row identity remounts
  the remaining message; saved history retains transient queue labels.
- Explicit queue rows omit their stage or claim delivery while waiting for a
  prior reply or a usage reset. Pending labels rely on hover or overflow mobile.
- Transport/upload failure erases the draft or leaves a ghost sending bubble;
  Stop during new-chat creation or upload can submit the cancelled message.
- Navigating to another chat or project displays its predecessor's local stage,
  or an in-flight upload retains blob previews after failure/unmount.
- A stored correlation/attachment marker reaches the native engine as owner
  text, breaking exact input or exposing internal bookkeeping. Initial turns,
  live steering, rejected-steer fallback and reset continuations must strip
  only the terminal marker while retaining stored keys and attached files.

Verify the real production dashboard and authenticated Runtime mutations using
an isolated database and a synthetic runner. No paid engine is launched. Record
each stage, bubble order/identity, screenshot and cleanup in a repeatable report.

- An accepted send exists only as scheduled preparation; Stop and Remove miss it.
- Two preparations finish out of order, reversing the owner's queue.
- A follow-up accepted before a turn starts steers it later, instead of waiting.
- A follow-up intended for turn A steers turn B after A finishes.
- Explicit Queue is ignored while a reply runs; implicit steering loses files.
- A cancelled preparation reports late success or failure and resurrects work.
- Stop in one chat affects another chat; a normal completion or error arriving
  after Stop overwrites the stop or starts a routing retry.
- A pending steer rejected after Stop becomes runnable again.
- Multiple steering preparations complete out of order or their media localizations
  overlap, reversing updates; a busy runner hides another runner's pending steers.
- Pause misses preparing sends without an assigned runner, then Resume starts them.
- Preparing reservations consume extra queue slots, bypass the limit, or leak
  pending counts. Equal timestamps allow later messages to claim first.
- Attachment validation admits missing, foreign, removed, duplicate or excessive files.
- A preparation is abandoned by a server restart and blocks the chat forever.
- Double submit creates duplicate work; upload errors erase the draft or overwrite
  newly typed text. Navigating between chats sends or restores to the wrong chat.
- Stop during a media upload interrupts the old reply but lets the pending upload
  submit a new message afterwards; aborting a partial batch leaks blob previews.
- Stop disappears while typing a follow-up; Queue and Send have ambiguous labels.

Use production dashboard mutations, Runtime/SQLite, durable scheduled arguments,
handoff, authenticated fake runner reports and real history finalization. Keep
the scheduler stopped and invoke only the selected scheduled calls: no real
models, Telegram or WhatsApp. Each run writes a JSON artifact even on failure.
