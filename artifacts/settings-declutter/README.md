# Settings with less text

An on-demand check for the Settings declutter. One fresh production Perry is
started with a temporary `PERRY_HOME`, a spare port, and no real runner or
engine. A stand-in computer checks in and reports Codex (signed in) and Claude
Code (signed out). A login with a long name, address and username is saved.
The dashboard then runs in headless Chrome. No model is called, and nothing is
sent to Telegram, WhatsApp or Tailscale.

```bash
pnpm build
PERRY_E2E_BROWSER=/usr/bin/google-chrome bun artifacts/settings-declutter/run.ts /tmp/settings-before   # on a build of main, with this script copied in
PERRY_E2E_BROWSER=/usr/bin/google-chrome bun artifacts/settings-declutter/run.ts /tmp/settings-after --before /tmp/settings-before/result.json
```

The output folder gets:

- `<section>-<light|dark>-<desktop|phone>.jpg`: every Settings section, whole,
  at 1280 wide and at a phone's 390 (touch, 2x).
- `table.md`: the words each section shows. With `--before`, the earlier run's
  count is beside it.
- `result.json`: every check, plus each section's text, word count and
  controls (role and name). With `--before`, the controls that were renamed.

The exit code is 0 only when every check passed.

## What could go wrong, and the check for it

- **Cutting words drops a setting.** Each section's controls are listed by
  role (button, switch, combobox, input, textarea, radio, checkbox). With
  `--before`, a section with fewer of any role fails, and so does a
  `--before` file that is missing or has no counts. Links are left out,
  since an explanatory link can go with its sentence.
- **A setting is still drawn but no longer saves.** A sample of each kind is
  changed through real mouse and key events, the page is reloaded, and the new
  value must still be there:
  - switches: Install overnight, Share usage diagnostics, Quiet hours, Settle
    idle chats, Screen access in chats, Meeting heads-ups;
  - selects: Archive after, Daily limit, Access for new chats;
  - the Theme segmented choice;
  - the assistant's Name, a text field saved as you type;
  - the default engine dropdown;
  - a key, saved and then cleared through its confirmation;
  - the Add a login form, kept after a reload, then deleted through its
    confirmation.
  Switches, the theme, the default engine, the key and the login are set back
  afterwards; each run starts from a fresh temporary home anyway.
- **A saved field still asks "Leave page?".** Once the Name is saved and the
  page has the server's answer, General is opened again at once; a navigation
  held by the browser's prompt fails the check (issue #480). Every navigation a
  prompt held is listed under `notes.heldNavigations`.
- **A new layout breaks the phone width or a long value.** No section may
  scroll sideways at 1280, 390 or 320. At 320, every switch must still share
  a line with its name (General's diagnostics is checked with Reload showing). The seeded computer has a long folder path
  and the login has a long name, address and username, so truncation shows in
  the photographs.
- **Keyboard users lose their way.** On General, Tab must move through the
  controls with a visible focus ring on at least five of six stops.
- **Dark mode is broken.** Every section is photographed in light and in dark.
- **The count measures the wrong thing.** Words are counted in the section's
  own column only: not the nav, not the phone's section switcher, and not
  tips, which only exist once hovered. Sections are opened only once their
  skeletons and loading lines are gone.
