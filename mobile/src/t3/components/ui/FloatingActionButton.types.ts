// From T3 Code's apps/mobile/src/components/ui/FloatingActionButton.types.ts, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
import type { StyleProp, ViewStyle } from "react-native";
import type { AppSymbolName } from "./AppSymbol";

export type FloatingActionButtonProps = {
  readonly onPress: () => void;
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly variant?: "extended" | "large";
  readonly expanded?: boolean;
  readonly tone?: "primary" | "secondary";
  readonly className?: string;
  readonly style?: StyleProp<ViewStyle>;
};
