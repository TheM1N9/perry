// From T3 Code's apps/mobile/src/components/ui/SegmentedControl.ios.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: SwiftUI's segmented picker (@expo/ui) in place of T3's own native control, which Perry doesn't ship;
// it keeps the system's colours, tinted with the theme's accent.
import { Host, Picker, Text } from "@expo/ui/swift-ui";
import { accessibilityLabel, disabled, pickerStyle, tag } from "@expo/ui/swift-ui/modifiers";
import { View } from "react-native";

import { SegmentedControl as FlatSegmentedControl } from "./SegmentedControl.shared";
import { useControlTheme } from "./useControlTheme";
import type { SegmentedControlProps } from "./SegmentedControl.types";

export type { SegmentedControlProps } from "./SegmentedControl.types";

export function SegmentedControl<Value extends string | number>(
  props: SegmentedControlProps<Value>,
) {
  const { colors, colorScheme } = useControlTheme();
  // UIKit adds a gray fill over the sunken card track.
  if (props.variant === "card") return <FlatSegmentedControl {...props} />;
  const selectedIndex = props.options.findIndex((option) => option.value === props.selected);
  return (
    <View className={props.className}>
      <Host colorScheme={colorScheme} seedColor={colors["--color-primary"]} style={{ height: props.size === "compact" ? 32 : 36 }}>
        <Picker
          selection={selectedIndex}
          onSelectionChange={(index: number) => {
            const option = props.options[index];
            if (option) props.onSelect(option.value);
          }}
          modifiers={[pickerStyle("segmented"), disabled(props.disabled ?? false)]}
        >
          {props.options.map((option, index) => (
            <Text key={`${typeof option.value}:${option.value}`} modifiers={[tag(index), ...(option.accessibilityLabel ? [accessibilityLabel(option.accessibilityLabel)] : [])]}>
              {option.label}
            </Text>
          ))}
        </Picker>
      </Host>
    </View>
  );
}
