// From T3 Code's apps/mobile/src/features/layout/workspace/WorkspaceTabDock.ios.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: the dock takes its tabs, the selected one, compose and the handlers as props in place of T3's
// workspace state, so Perry's tab layout feeds it; tabs carry SF Symbols, a label for VoiceOver and a badge in Perry's
// badge colour; compose says what it does and waits while it can't; and there is only the phone's floating
// window placement (compose beside the tabs), which Perry shows only with Liquid Glass.
import { requireNativeView } from "expo";
import { View, useWindowDimensions, type NativeSyntheticEvent, type ViewProps } from "react-native";
import { useControlTheme } from "../../../components/ui/useControlTheme";
import type { WorkspaceTabDockProps, WorkspaceTabDockTab } from "./WorkspaceTabDock.types";

const NativeSidebarTabBar = requireNativeView<
  ViewProps & {
    items: readonly WorkspaceTabDockTab[];
    selectedTab: string;
    selectedColor: string;
    badgeColor: string;
    appearance: string;
    showsCompose: boolean;
    composeEnabled: boolean;
    composeLabel: string;
    compact?: boolean;
    onSelectionChange: (event: NativeSyntheticEvent<{ tab: string }>) => void;
    onCompose: () => void;
  }
>("T3NativeControls", "SidebarTabBar");

/** The tab bar floating at the window's foot, with compose beside it, as T3 draws it on a phone. */
export function WorkspaceTabDock(props: WorkspaceTabDockProps) {
  const { width: windowWidth } = useWindowDimensions();
  const { colors, colorScheme } = useControlTheme();
  const compact = true;
  const onCompose = props.compose?.onPress;
  // UIKit loses accessible names when updating nil-titled items in place.
  const tabBarKey = props.tabs.map((tab) => tab.id).join(":");
  return (
    <View
      pointerEvents="box-none"
      style={{ position: "absolute", left: 0, bottom: 0, height: 128, width: windowWidth }}
    >
      <NativeSidebarTabBar
        key={tabBarKey}
        items={props.tabs}
        selectedTab={props.selectedTab}
        selectedColor={colors["--color-primary"]}
        badgeColor={props.badgeColor}
        appearance={colorScheme}
        showsCompose={onCompose !== undefined}
        composeEnabled={!props.compose?.disabled}
        composeLabel={props.compose?.label ?? ""}
        compact={compact}
        onCompose={() => onCompose?.()}
        onSelectionChange={({ nativeEvent }) => {
          const tab = props.tabs.find((candidate) => candidate.id === nativeEvent.tab);
          if (tab) props.onSelectTab(tab.id);
        }}
        // Keep the host stable while UIKit updates the bars' intrinsic size and safe area together.
        style={{
          position: "absolute",
          bottom: 0,
          left: compact ? 8 : 0,
          right: compact ? 12 + (onCompose ? 0 : 64) : 0,
          height: 128,
        }}
      />
    </View>
  );
}
