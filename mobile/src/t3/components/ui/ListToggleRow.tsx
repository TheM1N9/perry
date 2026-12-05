// From T3 Code's apps/mobile/src/components/ui/ListToggleRow.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
import { T, useGT } from "../../lib/gt";
import { useState } from "react";
import { Pressable } from "react-native";

import { AppText } from "./AppText";
import { ListRowLayout, type ListRowContentProps } from "./ListRowLayout";
import { ThemedSwitch } from "./ThemedSwitch";

/**
 * A mixed row flips the value last picked on it, so a pick that some environments dropped can be
 * undone. Before any pick, it sets the value on everywhere.
 */
export function ListToggleRow(
  props: Omit<ListRowContentProps, "detail"> & {
    readonly value: boolean | null;
    readonly onValueChange: (value: boolean) => void;
  },
) {
  const gt = useGT();
  const [picked, setPicked] = useState(false);
  const pick = (value: boolean) => {
    setPicked(value);
    props.onValueChange(value);
  };
  return (
    <ListRowLayout
      icon={props.icon}
      leading={props.leading}
      label={props.label}
      description={props.description}
      meta={props.meta}
      disabled={props.disabled}
      accessory={
        props.value === null ? (
          <Pressable
            accessibilityLabel={
              picked
                ? gt`Set ${{ label: props.label }} off for selected environments`
                : gt`Set ${{ label: props.label }} on for selected environments`
            }
            accessibilityRole="button"
            accessibilityHint={props.description}
            accessibilityState={{ disabled: Boolean(props.disabled) }}
            disabled={props.disabled}
            className="rounded-full bg-subtle px-3 py-2 active:opacity-70"
            onPress={() => pick(!picked)}
          >
            <AppText className="text-sm font-t3-medium text-foreground">
              {picked ? <T>Mixed · Set off</T> : <T>Mixed · Set on</T>}
            </AppText>
          </Pressable>
        ) : (
          <ThemedSwitch
            accessibilityLabel={props.label}
            accessibilityHint={props.description}
            disabled={props.disabled}
            style={{ alignSelf: "center" }}
            onValueChange={pick}
            value={props.value}
          />
        )
      }
    />
  );
}
