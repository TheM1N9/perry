"use client";

import type { useRouter } from "next/navigation";
import { undoLatest } from "./undo-remove";

/*
 * Keyboard moves that work anywhere in the dashboard, where Slack and T3 Code put them: Alt+↑ / Alt+↓ for the
 * chat above or below the open one in the sidebar, and ⌘Z / Ctrl+Z to undo the last delete while its Undo shows.
 * Neither fires while typing in a field, where those keys already mean something.
 */

type Router = ReturnType<typeof useRouter>;

/** Open the chat `step` rows from the open one, in the sidebar's order (pinned, then newest, then projects' open folders). */
export function stepChat(step: 1 | -1, router: Router) {
  const rows = [...document.querySelectorAll<HTMLAnchorElement>("a[data-chat-row]")];
  if (!rows.length) return;
  const at = rows.findIndex((row) => row.getAttribute("aria-current") === "page");
  const next = rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + step))];
  if (!next || next === rows[at]) return;
  next.scrollIntoView({ block: "nearest" });
  router.push(next.getAttribute("href")!);
}

function typing(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  return Boolean(element?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='textbox']"));
}

/** The handler for the window's keydown, or false when the key is not one of these. */
export function navigationKey(event: KeyboardEvent, router: Router): boolean {
  if (event.defaultPrevented || typing(event.target)) return false;
  if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    stepChat(event.key === "ArrowDown" ? 1 : -1, router);
    return true;
  }
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "z") return undoLatest();
  return false;
}
