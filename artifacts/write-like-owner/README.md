# Write like the owner (#673)

One end-to-end run of Settings › How you write against a fresh production Perry: temporary `PERRY_HOME`,
spare port, the real runner, Grok Build played by `../engine-acp/fake-agent.ts`, headless Chrome with
synthetic clicks only. No real mail, account or pointer is used, and the temporary home is deleted.

```bash
pnpm build
PERRY_E2E_BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  bun artifacts/write-like-owner/run.ts artifacts/write-like-owner
```

It checks that:

- an owner's scheduled job (here "Draft inbox replies") is given the style notes;
- local speech gets the personal vocabulary;
- the page shows both, and each section's switch turns it off, survives a reload and keeps the list;
- with the switches off, the next job run has no style notes and speech has no vocabulary;
- the page has no sideways scroll at 390 px.

`result.json` holds the checks; `on-desktop.png`, `off-desktop.png` and `off-phone.png` are the page.
