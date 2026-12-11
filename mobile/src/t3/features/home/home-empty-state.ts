// From T3 Code's apps/mobile/src/features/home/home-empty-state.ts, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: Perry's states and words in place of T3's environments and projects: loading or searching, Perry
// out of reach with nothing kept on the phone (never a spinner then), nothing found, all settled, and no chats yet,
// which names the button that starts one (the pencil in the header, or Android's New chat button), or the project.
export interface HomeEmptyState {
  readonly title: string;
  readonly detail: string;
  readonly loading: boolean;
}

export function deriveHomeEmptyState(input: {
  /** Perry can't be reached (not merely connecting). */
  readonly offline: boolean;
  /** It is this phone that has no connection, not Perry that doesn't answer. */
  readonly phoneOffline?: boolean;
  /** The first page hasn't come yet. */
  readonly loading: boolean;
  readonly search: string;
  /** The project whose chats show. */
  readonly project?: string;
  readonly settledCount: number;
  /** What the button that starts a chat is called on this phone. */
  readonly newChatButton: string;
}): HomeEmptyState {
  if (input.offline) {
    return {
      title: input.phoneOffline ? "You're offline" : "Can't reach Perry",
      detail: input.phoneOffline ? "Your chats show here once you're back online." : "Your chats show here once Perry is back.",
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
      detail: `No chat${input.project ? ` in ${input.project}` : ""} has “${input.search}” in its title or messages.`,
      loading: false,
    };
  }

  if (input.project) {
    return { title: input.settledCount > 0 ? "All settled" : "No chats yet", detail: `New chats you start here stay in ${input.project}.`, loading: false };
  }

  if (input.settledCount > 0) {
    return {
      title: "All settled",
      detail: `Tap ${input.newChatButton} to ask Perry something, or bring a chat back from Settled below.`,
      loading: false,
    };
  }

  return {
    title: "No chats yet",
    detail: `Tap ${input.newChatButton} to ask Perry something.`,
    loading: false,
  };
}
