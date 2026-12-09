// From T3 Code's apps/mobile/src/features/settings/components/SettingsRow.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: a row opens an Expo Router address (or runs onPress) instead of a navigation target, with no split-view sidebar; a test id.
import { router, type Href } from "expo-router";
import type { ComponentProps } from "react";
import { Platform } from "react-native";

import { ListRow } from "../../../components/ui/ListRow";

export function SettingsRow(props: {
  readonly disabled?: boolean;
  readonly icon: ComponentProps<typeof ListRow>["icon"];
  readonly label: string;
  readonly value?: string;
  readonly valuePosition?: "below" | "trailing";
  readonly href?: Href;
  readonly onPress?: () => void;
  readonly testID?: string;
}) {
  const valueBelow =
    props.valuePosition === "below" ||
    (props.valuePosition === undefined && Platform.OS === "android");
  const content = {
    icon: props.icon,
    label: props.label,
    description: valueBelow ? props.value : undefined,
    detail: valueBelow ? undefined : props.value,
    disabled: props.disabled,
  };
  const onPress = () => {
    if (props.href) router.push(props.href);
    else props.onPress?.();
  };
  return <ListRow {...content} testID={props.testID} onPress={onPress} />;
}
