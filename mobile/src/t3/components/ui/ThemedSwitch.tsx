// From T3 Code's apps/mobile/src/components/ui/ThemedSwitch.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
import { Platform, Switch } from "react-native";

import { haptic } from "~/ui/haptic";
import { NativeSwitch } from "./NativeSwitch";
import type { ThemedSwitchProps } from "./NativeSwitch.types";

export type { ThemedSwitchProps } from "./NativeSwitch.types";

export function ThemedSwitch(props: ThemedSwitchProps) {
  if (Platform.OS === "android") {
    // The iPhone's switch gives its own tap; Android's doesn't.
    return <NativeSwitch {...props} onValueChange={props.onValueChange && ((value) => { haptic.select(); props.onValueChange?.(value); })} />;
  }

  return (
    <Switch
      {...props}
      ios_backgroundColorClassName="accent-switch-inactive-track"
      trackColorOffClassName="accent-switch-inactive-track"
      trackColorOnClassName="accent-switch-active-track"
    />
  );
}
