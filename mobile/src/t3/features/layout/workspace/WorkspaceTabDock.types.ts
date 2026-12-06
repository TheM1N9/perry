// Perry's own: what Perry's tab layout gives T3's tab dock (WorkspaceTabDock.ios.tsx) in place of T3's workspace state.

/** A tab: its route's id, what VoiceOver calls it, its SF Symbols, and its badge, if any. */
export interface WorkspaceTabDockTab {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly selectedIcon?: string;
  readonly badge?: string;
}

export interface WorkspaceTabDockProps {
  readonly tabs: readonly WorkspaceTabDockTab[];
  readonly selectedTab: string;
  readonly onSelectTab: (id: string) => void;
  /** The badges' fill. */
  readonly badgeColor: string;
  /** The round button beside the tabs; none leaves its room empty. */
  readonly compose?: { readonly label: string; readonly disabled: boolean; readonly onPress: () => void };
}
