// From T3 Code's apps/mobile/src/features/threads/thread-list-v2-row-appearance.ts, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: the full-screen list's appearance only (Perry has no sidebar pane or selected row), without the
// new-thread-on-branch menu title.
import type { MobileThemeVariables } from "../../lib/mobileTheme";

export const THREAD_LIST_V2_ROW_CONTENT_CLASS_NAME = "px-5 py-2.5";
export const THREAD_LIST_V2_ROW_DIVIDERS = true;

export function getThreadListV2RowAppearance(theme: MobileThemeVariables) {
  return {
    className: "bg-screen",
    interactionClassName: "bg-row-hover",
    interactionOpacity: 1,
    foregroundClassName: "text-foreground",
    mutedForegroundClassName: "text-foreground-muted",
    tertiaryForegroundClassName: "text-foreground-tertiary",
    mutedIconTintClassName: "accent-foreground-muted",
    tertiaryIconTintClassName: "accent-foreground-tertiary",
    swipeBackgroundColor: theme["--color-screen"],
  };
}
