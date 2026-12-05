// From T3 Code's apps/mobile/src/features/home/home-empty-state.ts, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: Perry's states and words in place of T3's environments and projects: loading or searching, Perry
// out of reach with nothing kept on the phone (never a spinner then), nothing found, all settled, and no chats yet.
export interface HomeEmptyState {
  readonly title: string;
  readonly detail: string;
  readonly loading: boolean;
}

export function deriveHomeEmptyState(input: {
  /** Perry can't be reached (not merely connecting). */
  readonly offline: boolean;
  /** The first page hasn't come yet. */
  readonly loading: boolean;
  readonly search: string;
  readonly settledCount: number;
}): HomeEmptyState {
  if (input.offline) {
    return {
      title: "Perry isn't reachable",
      detail: "Your chats show here once Perry is back.",
      loading: false,
    };
  }

  if (input.loading) {
    return input.search
      ? { title: "Searching", detail: `Looking for “${input.search}” in your chats.`, loading: true }
      : { title: "Loading chats", detail: "Getting your chats from Perry.", loading: true };
  }

  if (input.search) {
    return {
      title: "Nothing found",
      detail: `No chat has “${input.search}” in its title or messages.`,
      loading: false,
    };
  }

  if (input.settledCount > 0) {
    return {
      title: "All settled",
      detail: "Start a new chat, or bring one back from Settled below.",
      loading: false,
    };
  }

  return {
    title: "No chats yet",
    detail: "Start a new chat. Your chats with Perry on any device show up here.",
    loading: false,
  };
}
