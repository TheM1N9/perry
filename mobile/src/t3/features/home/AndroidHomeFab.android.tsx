// From T3 Code's apps/mobile/src/features/home/AndroidHomeFab.android.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: the button is T3's extended FloatingActionButton (components/ui) with the compose icon and the
// caller's label, collapsing to its icon on scrolling down as T3's ScrollComposeButton does; Perry's tabs are the
// system's bottom bar, which the screen already ends above, so there are no floating tabs, workspace or sidebar to
// make room for; and a disabled button (no connection) is hidden.
import { useRef, useState, type ComponentProps } from "react";
import { View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { FloatingActionButton } from "../../components/ui/FloatingActionButton";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import {
  androidHomeFabPosition,
  type AndroidHomeFabLayout as SharedAndroidHomeFabLayout,
} from "./AndroidHomeFab.shared";
import { FabScrollContext, FabTopContext } from "./FabScrollContext";
import { updateFabScroll } from "./fab-scroll";

export function AndroidHomeFabLayout(props: ComponentProps<typeof SharedAndroidHomeFabLayout>) {
  const [expanded, setExpanded] = useState(true);
  const { fabSize } = useAndroidControlSizing();
  const scrollState = useRef({ anchor: 0, expanded: true });
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const next = updateFabScroll(
      scrollState.current,
      contentOffset.y,
      contentSize.height - layoutMeasurement.height,
    );
    if (next.expanded !== scrollState.current.expanded) setExpanded(next.expanded);
    scrollState.current = next;
  };

  const showFab = !props.disabled;
  const fabPosition = androidHomeFabPosition(0);
  const fabTop = showFab ? fabPosition.bottom + fabSize : undefined;

  return (
    <View className="flex-1">
      <FabScrollContext value={onScroll}>
        <FabTopContext value={fabTop}>{props.children}</FabTopContext>
      </FabScrollContext>
      {showFab ? (
        <FloatingActionButton
          label={props.label}
          icon="square.and.pencil"
          variant="extended"
          tone="primary"
          expanded={expanded}
          onPress={props.onStartNewTask}
          className="absolute"
          style={fabPosition}
        />
      ) : null}
    </View>
  );
}
