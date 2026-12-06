// From T3 Code's apps/mobile/src/components/ui/SheetHeader.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: the inline header only (Perry's sheets draw their own bar), without actions, menus or the dismiss guard; the close button may be left out where the confirm closes the sheet; a test id.
import { useGT } from "../../lib/gt";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "./AppActivityIndicator";
import { AppText } from "./AppText";
import { SymbolView } from "./AppSymbol";
import { IconButton } from "./IconButton";

type SheetConfirmation = {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly loading?: boolean;
};

export type SheetHeaderProps = {
  readonly title: string;
  readonly subtitle?: string;
  readonly onClose?: () => void;
  readonly onCancel?: () => void;
  readonly accessibilityLabel?: string;
  readonly dismissDisabled?: boolean;
  readonly confirm?: SheetConfirmation;
  readonly trailing?: ReactNode;
  readonly testID?: string;
};

export function SheetCloseButton(props: {
  readonly onClose?: () => void;
  readonly onCancel?: () => void;
  readonly accessibilityLabel?: string;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  return (
    <IconButton
      icon="xmark"
      accessibilityLabel={props.accessibilityLabel ?? (props.onCancel ? gt`Cancel` : gt`Close`)}
      disabled={props.disabled}
      onPress={props.onCancel ?? props.onClose}
    />
  );
}

function InlineConfirmation({ confirmation }: { readonly confirmation: SheetConfirmation }) {
  const confirmDisabled = confirmation.disabled || confirmation.loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={confirmation.label}
      accessibilityState={{
        disabled: Boolean(confirmDisabled),
        busy: Boolean(confirmation.loading),
      }}
      disabled={confirmDisabled}
      onPress={confirmation.onPress}
      className={
        confirmDisabled
          ? "size-11 items-center justify-center rounded-full bg-subtle-strong"
          : "size-11 items-center justify-center rounded-full bg-prominent-action"
      }
    >
      {confirmation.loading ? (
        <AppActivityIndicator colorClassName="accent-icon-subtle" />
      ) : (
        <SymbolView
          name="checkmark"
          size={20}
          tintColorClassName={
            confirmDisabled ? "accent-icon-subtle" : "accent-prominent-action-foreground"
          }
        />
      )}
    </Pressable>
  );
}

export function SheetHeader(props: SheetHeaderProps) {
  const close =
    props.onCancel || props.onClose ? (
      <SheetCloseButton
        {...(props.onCancel ? { onCancel: props.onCancel } : { onClose: props.onClose })}
        accessibilityLabel={props.accessibilityLabel}
        disabled={props.dismissDisabled}
      />
    ) : null;
  const confirm = props.confirm ? <InlineConfirmation confirmation={props.confirm} /> : null;
  const trailing =
    props.trailing || confirm ? (
      <View className="flex-row items-center gap-2">
        {props.trailing}
        {confirm}
      </View>
    ) : undefined;

  return (
    <View testID={props.testID} className="flex-row items-center gap-3 px-4 pt-3 pb-3">
      {close}
      <View className="min-w-0 flex-1 gap-1">
        <AppText numberOfLines={1} accessibilityRole="header" className="text-base font-t3-bold text-foreground">
          {props.title}
        </AppText>
        {props.subtitle ? (
          <AppText
            numberOfLines={1}
            ellipsizeMode="middle"
            className="text-xs text-foreground-muted"
          >
            {props.subtitle}
          </AppText>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}
