# Default font sizes against T3 Code's

An on-demand check that the dashboard's text is not smaller than T3 Code's
equivalent text. The dashboard is what the desktop app and browsers show. One
fresh production Perry is started with a temporary `PERRY_HOME`, a spare port,
and no runner or engine. A few chats, messages and a Board task are written
through the backend. The dashboard then runs in headless Chrome, and the check
reads each element's computed `font-size` there. No model is called.

```bash
pnpm build
PERRY_E2E_BROWSER=/usr/bin/google-chrome bun artifacts/font-sizes/run.ts /tmp/perry-font-sizes
# Side by side with an earlier run (say, on main):
PERRY_E2E_BROWSER=/usr/bin/google-chrome bun artifacts/font-sizes/run.ts /tmp/perry-font-sizes-after --before /tmp/perry-font-sizes/result.json
```

The output folder gets:

- `result.json`: every check, and each element's size and line height.
- `table.md`: the table printed at the end.
- Photographs `{chat,board,settings}-{light,dark}-{desktop,narrow}.png`, at
  1280×800 and 390×844 (a phone, with touch).

The exit code is 0 only when every check passed.

## The targets

The targets are T3 Code's sizes at its default settings: a 16px root, 14px
prompt and 13px code (`packages/contracts/src/settings.ts`). Each size comes
from the Tailwind class on T3 Code's equivalent element, in its source and
built CSS (`apps/web/src`):

| Element | T3 Code |
| --- | --- |
| Sidebar chat row, nav item | `text-sm`, 14px (`ui/sidebar.tsx` menu button) |
| Sidebar section label, status label | `text-xs`, 12px |
| Chat header title | `text-sm`, 14px |
| User and assistant message | `text-sm`, 14px (the `.chat-markdown` wrapper in `ChatMarkdown.tsx`) |
| Code block | `--font-size-code`, 13px |
| Inline code | 0.85em of 14px, 11.9px |
| Message timestamp, composer hint, tooltip | `text-xs`, 12px |
| Composer | `--font-size-prompt`, 14px; 16px on touch (`--font-size-prompt-touch`) |
| Settings nav item, row label | `text-sm`, 14px |
| Settings section title | `text-base`, 16px (`settingsLayout.tsx`) |
| Settings description | `text-xs`, 12px |
| Small button | `Button size="sm"`: the base `sm:text-sm`, 14px |
| Compact header button | `Button size="compact"`: `text-xs`, 12px |
| Board card title | `text-sm`, 14px |
| Board card body | the Board's own 13px |
| Board card and list meta | `text-xs`, 12px |
| Menu item | `sm:text-sm`, 14px (`ui/menu.tsx`) |
| Toast | `text-sm`, 14px (`ui/toast.tsx`) |

Perry may be larger than T3 Code. Its chat prose and composer are 15px.

## What could go wrong, and the check for it

- **An element is smaller than T3 Code's.** Each probe reads the computed size
  in Chrome and fails below its target. A probe that finds no element fails
  too, so a renamed class can't pass silently.
- **A popup's size is never read.** Menus, tooltips and toasts only exist once
  opened. Each probe opens its own popup with real mouse events: the account
  menu, a hover on an unread chat row, and the Quiet hours switch, which
  toasts.
- **Bigger text pushes sidebar rows out of line.** Every chat row in the
  sidebar must still be 32px tall.
- **Bigger text wraps the composer.** Its Reply options and Access controls
  must share one row, at both widths.
- **Bigger text overflows.** No page may scroll sideways, at either width. With
  `--before`, no button in Chat, Board or Settings may cut off words it did not
  cut off before.
- **The page looks wrong anyway.** It saves photographs in light and dark, at
  both widths, to look at.

The phone app's sizes are React Native constants (`mobile/src/theme.ts`,
`mobile/src/ui/index.tsx`), not measured here. The apps check
(`../apps-integration/run.ts`) photographs the phone's web build.
