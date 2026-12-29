# Filing outside status reports (#362)

## Failure inventory

- A new installation or an upgrade changes where a line goes before the
  owner opts in. A request without the dashboard key reads or changes the
  switch. A restart or an earlier setup choice overrides a later opt-out.
- An ordinary report about an upload, the Approve button or a rules page
  is refused or quietly filed in Imported references. The memory tool
  reports a different page from the stored row. A repeat creates a second
  active row or confirms an owner line or an old imported reference.
- A renamed or nested heading changes which section gets the report.
  Repeating a batch, or adding one fresh line to it, duplicates old lines.
  An unfinished Markdown fence absorbs the report, relabels an owner's
  block or causes a write to throw. The fallback page can be unfinished too.
  A complete inline code example blocks later writes. An approved weekly
  rollup is mistaken for a writable daily page.
  On upgrade, an older parser's single owner block gets split and credited
  to the first tool that appends a report.
- An append works through one tool but fails through the other. Both a
  project's own journal and a named Journey must keep their project and
  date. A chat-only fact or guest write escapes its original scope.
- The report is filed as the owner's word, loses its unverified label on
  read or after restart, becomes a standing instruction, or grants a job
  permission. A secret leaks through a report, receipt, or saved page.
- A factual prefix conceals an instruction, a preference, a disguised
  character, a heading, or a second line. An unsafe section or a title
  change bypasses the text check. A mixed append must be handled as a
  whole. Other plain facts must keep saving with the switch off or on.
- A report can replace protected content, supersede an owner line, rewrite
  About me or Lately, land under an explicit pin, or skip a revision
  check. An old review becomes consent, a tool decision is cleared, or a
  new Brain approval appears.
- Toggling rewrites history. After reopening the database the switch
  disagrees with Settings, or undoing the opt-in erases saved facts.
- No test should touch a real installation, call a provider, or start
  a scheduled job. Record results in JSON and remove disposable homes.

## Replay

Run the automatic and diverted-write replays with the repo's Node loader.
The first also exercises the owner switch using the real tool, mutations,
SQLite and a simulated upgrade with both pending Brain and tool decisions.
The second checks ambiguous appends, redirection and stale revisions.

```sh
pnpm dlx node@22 --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/memory-capture/automatic.mjs
pnpm dlx node@22 --experimental-transform-types --import ./artifacts/secrets-at-rest/node-loader.mjs artifacts/memory-capture/diverted.mjs
```

The output directory is an optional final argument. Each run records
`result.json`. Use an isolated dashboard for the visual check. Open
Settings → What Perry knows about you, change the switch, reopen the
dashboard and verify the journal and the unverified source on the saved
line. Switching off must leave earlier pages intact.

For an installation whose owner already opted in, set
`PERRY_FILE_OUTSIDE_CHECKPOINTS=1` in that installation’s settings file
before starting the updated server. This only seeds an unset choice.
A later switch change survives restarts even with that variable set.
Existing reports and retired reviews are never refiled by this setting.
