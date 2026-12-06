// From T3 Code's apps/mobile/src/features/home/AndroidHomeFab.shared.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: the button's label is the caller's (Perry's "New chat"), and there is no sidebar.
import type { ReactNode } from "react";

export function AndroidHomeFabLayout(props: {
  readonly onStartNewTask: () => void;
  readonly label: string;
  readonly children: ReactNode;
  readonly disabled?: boolean;
}) {
  return <>{props.children}</>;
}

/**
 * The filter button stacks on the New thread FAB from this same origin so the two
 * cannot drift apart. In dp rather than a rem class so Material's 16dp margin does
 * not grow with the app's text size.
 */
export function androidHomeFabPosition(safeAreaBottom: number) {
  return { right: 16, bottom: safeAreaBottom + 16 };
}
