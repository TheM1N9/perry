// From T3 Code's apps/mobile/src/features/threads/thread-row-emphasis.ts, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: it takes the row's status kind (thread-list-v2-items.tsx) in place of T3's thread list status; a
// chat that is working recedes, as T3's working and waiting threads do.
import type { ThreadRowStatusKind } from "./thread-list-v2-items";

export function shouldRecedeThreadRow(input: {
  readonly status: ThreadRowStatusKind | null;
  readonly selected: boolean;
}): boolean {
  return !input.selected && input.status === "working";
}
