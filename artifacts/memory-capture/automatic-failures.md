# Automatic Brain saving: failure inventory

Written before implementation or the isolated replay.

- Ordinary owner facts or pages wait for permission instead of saving.
- Imported preference-like text creates a blocking Brain approval, or is silently promoted to the owner's standing instructions.
- Repeated imported reference saves duplicate facts, replace an owner preference, or escape their project/chat scope.
- The remember tool inherits global scope from an owner's superseded preference before the backend demotes an imported instruction to reference data, leaking a project reference into other chats.
- An imported instruction with the same words as an owner-core memory deduplicates into the owner's row and falsely confirms it instead of retaining unverified provenance.
- An imported edit to About me or a pinned instruction page waits for approval instead of being retained as reference data.
- Full-access Riff replacements still require Accept, lose undo history, retain a stale proposal, or overwrite a concurrent owner edit.
- Ask-mode Riff loses its explicit review behavior when Full access is enabled elsewhere.
- Secret redaction, guest isolation or persistence after reopening SQLite regresses.
- Scheduled summary/Lately saves are blocked after reading source material, or lose their unverified provenance.
- A multiline imported save creates several blocks, but only one row gets tool provenance; a redaction notice is lost when About me redirects to reference data.
- A scheduled project job supersedes a globally visible fact with a project-only replacement, hiding it from other chats. Reject incompatible scope before superseding, and allow an explicit shared-scope correction.
- Reading a saved imported reference through Brain tools fails to mark the turn as outside-derived, so a later summary or Lately save loses provenance.
- Verification invokes a real model, sends a message, writes to the installed home, leaves a runtime alive, or reports setup as acceptance.

Use the actual registered runtime handlers and native SQLite in a disposable home,
without starting the scheduler or an engine. Preserve a bounded result artifact
and remove the fixture home normally. This proves backend save and approval
contracts; it does not prove that a live model chooses to call a memory tool.

## Acceptance

The original handlers saved the owner preference, then failed the imported
reference case by creating a pending proposal instead of saving. The repaired
journey passed 19 checks: owner/reference saves, provenance-compatible deduplication, instruction/data
separation, About me preservation, project scope, immediate Full Riff edits and
history, stale revision refusal, Ask review, no pending save approvals, Lately
provenance, guest isolation, tool-level project scope and SQLite restart persistence. No network/model
was used; the final fixture home was removed normally.

Review replay reproduced a multiline imported save with only one tool-origin
row. Every created block now receives provenance and metadata, and the receipt
keeps the earlier redaction notice. Project jobs cannot supersede a shared fact
into a narrower scope; an explicit shared-scope correction saves without asking
permission. The authenticated MCP routing replay separately verifies that a
fresh turn reading a saved imported page marks its summary and Lately output
as unverified/tool-origin.

```powershell
pnpm exec node --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/memory-capture/automatic.mjs "$env:TEMP/automatic-brain"
```

CI retains `result.json` alongside the Full-access approval replay on each OS.

## Quiet answer preferences (#836)

- A clear, lasting owner preference creates a review on a paired computer or
  stays pending on an unpaired install. A single message with two preferences
  creates two requests. A retry duplicates a line or a history entry.
- A one-off instruction, forwarded text, quotation, attachment, reaction, model
  switch, consolidation guess, tool argument or secret becomes a lasting rule.
  A job or an imported source can overwrite an owner preference.
- A correction replaces a different preference. Undo of an older save clobbers
  a later change, duplicates the old value or revives a removed line. Edit,
  remove, restart or the learning switch loses its effect.
- Upgrade treats an old suggestion as consent, leaves a stale request in
  Settings, Brain or the approval queue, or clears unrelated tool approvals.
  A second startup reapplies it or a large backlog never finishes.
- The new flow breaks ordinary saves, unverified references, explicit document
  review, mail consent, vocabulary learning or the existing undo history.
- A normal profile note about how someone replies, their model or tone is
  mistaken for a preference. A tool claims an unsupported default was saved.
  A lasting request with a polite ending fails to save, or a stale review
  surfaces or can be answered before the upgrade batch runs.
- An untagged paraphrase of a model guess becomes a profile instruction.
  An existing owner line with identical words blocks a correction, gets
  duplicated or disappears on Undo. A full About me page prevents a turn.
- Two identical owner lines block an explicit default, both acquire a setting,
  or a retry creates history. Undo removes an original line. Editing, removing
  or correcting a reused default changes a sibling in a different section or
  leaves the page and its rows out of sync. A matching imported, archived,
  scoped or already assigned line is ignored when it should prevent reuse.
  Check both orders. A missing or stale row must not transfer authority.
- After saving a default, the owner adds another copy. A subsequent edit,
  removal or Undo drops that new copy, changes its origin, or moves the
  setting onto it. Editing to match another line must keep both identities.
- A page edit inserts a copy above the default, deletes a copy before it,
  reorders headings or collapses identical lines under one heading. The
  answer must stay on its own surviving line. Deleting that line must not
  transfer it to a different section. Stale settings actions should be
  rejected as a changed preference rather than a server failure.
- Renaming the setting's heading swaps its row with a sibling, especially
  if the owner also moves the sibling above the renamed section. A later
  Remove must leave the independently written note under its own heading.
- Inserting an unrelated line above two copies within one section shifts
  both positions. The default must keep its occurrence among the copies
  even when the old position now holds the other one.
- Editing or forgetting an ordinary copy by ID targets the first matching
  sentence, changes the saved preference, or leaves an orphan after the
  rows shift. Try both orders, a shared heading, a second ordinary copy,
  and a chat forgetting only the ordinary line. Compare the IDs, page,
  Settings and Undo. Check missing, out-of-range, superseded and conflicting
  positions, an old page revision and a mismatched heading or spelling.
  A rejected operation must leave both the page and the rows unchanged.
- The owner moves and rewords a setting across an identical line in a
  single page save. Its ID or slot disappears, the sibling takes its place,
  or the next Settings edit changes the sibling. Try before, after and in
  place. Deletion, unrelated new text, equally plausible alternatives and a
  better local edit must not pick up a default by accident. Assistant and
  job rewrites must never turn ordinary prose into an answer preference.
- "Be brief" and "Be there by noon" share half the words of the shorter
  line. The latter must stay a calendar note even if it is the only new
  text before or after an unchanged copy. Nor may a different category
  of answer or a sentence containing a whole rule inherit the old slot.
- A correction by ID uses an ordinary duplicate to change a confirmed
  answer indirectly. Superseding, condensing or removing multiple ordinary
  lines must leave the saved preference in its original section.
- A malformed replacement splits one memory into several page blocks,
  drops the intended row or writes text that no longer matches the page.
  A stale operation in a batch must not partially apply. Check again
  after restarting SQLite, with no new reviews or background activity.
- A valid single-item edit starting with a checked or unchecked box is
  mistaken for a split. The checkbox belongs to the Markdown marker.
  Check that the selected row keeps its ID and parsed words, including
  when they match an existing setting, in either order. A plain paragraph
  keeps a literal checkbox prefix. A checkbox followed by a second block,
  an empty replacement or a new heading must still roll back the edit.
- Indented continuation lines lose their indentation when Markdown is
  parsed. A valid one-block edit should keep its ID and the parsed words.
  IDs already superseded are missing from a Forget request and must not
  stop a current row in the same request from being forgotten.
- An agent edits About me and removes a confirmed default while identical
  text survives under another heading, or uses a capitalization variant
  above the original to change the default. Unrelated updates should still
  work. Rejected edits must leave the page, Settings and history unchanged.
- A preference about flights, food or family is mistaken for a global tone
  or language. Natural requests about future replies are missed or a tool
  implies an unsupported request was saved.
- A message in a project silently changes the owner's defaults in unrelated
  chats. A project or attachment opt-out turns off all subsequent learning.
- "Give short answers" and "give detailed answers" work inconsistently.
  A preference about responses from another person is mistaken for a rule
  about Perry's replies.
- Synonymous modifiers in one request cancel a clear default, or the parser
  accidentally accepts mixed or conflicting clauses while combining them.
- A drafting preference for email or a particular audience is filtered as
  a global answer default because it shares a verb, a noun and an adjective.

## Phone calls and answer defaults (#841)

- A shared owner chat or a background job tries to save a fact about
  answering the phone. The tool refuses it, reports a save without a row,
  creates an approval, or turns "short calls" into an answer setting.
- A repeat creates two active facts. The fact disappears after reopening
  SQLite or after correcting or undoing an unrelated answer setting.
- A private copy becomes global, or a reference from outside is counted as
  an owner confirmation. It must keep its scope and provenance.
- A phone phrase hides a real answer instruction elsewhere on the line,
  including another verb, a list of adjectives, or directions before the
  phone phrase. An explicit answer tag must still block a tool guess.
- A broad exception for "phone" admits "Prefers concise answers on the
  phone." A direct owner request must still be editable and reversible.
- The production dashboard shows a review, hides the fact, or disagrees with
  Settings after a restart. Verify with a disposable profile and no model,
  outside requests or live messages.
