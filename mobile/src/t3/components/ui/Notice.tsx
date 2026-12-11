// From T3 Code's apps/mobile/src/components/ui/Notice.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: `announce` false keeps a notice on a screen behind another from being read out.
import { useGT } from "../../lib/gt";
import { useEffect, useRef } from "react";
import { AccessibilityInfo, Platform, Pressable, View } from "react-native";

import { cn } from "../../lib/cn";
import { haptic } from "~/ui/haptic";
import { AppText } from "./AppText";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { GlassSurface } from "./GlassSurface";

export function Notice(props: {
  readonly message: string;
  readonly tone?: "default" | "danger";
  readonly icon?: AppSymbolName;
  readonly iconTone?: "default" | "danger";
  readonly floating?: boolean;
  readonly onDismiss?: () => void;
  readonly dismissLabel?: string;
  readonly announce?: boolean;
}) {
  const gt = useGT();
  const danger = props.tone === "danger";
  // Read when the message changes, not when the screen it is on comes to the front.
  const announce = useRef(props.announce ?? true);
  announce.current = props.announce ?? true;
  // Felt only where the screen says it is the one in front: a list's error from behind another screen stays quiet.
  const felt = useRef(false);
  felt.current = props.announce === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- announces the message to VoiceOver through AccessibilityInfo
  useEffect(() => {
    // Live regions reach TalkBack; VoiceOver needs an explicit announcement.
    if (Platform.OS === "ios" && announce.current) AccessibilityInfo.announceForAccessibility(props.message);
    // A failure felt as well as read, but not from a screen behind another.
    if (danger && felt.current) haptic.error();
  }, [props.message, danger]);

  const content = (
    <View className="flex-row items-start gap-3">
      {props.icon ? (
        <View className="pt-0.5">
          <SymbolView
            name={props.icon}
            size={16}
            tintColorClassName={
              danger || props.iconTone === "danger"
                ? "accent-danger-foreground"
                : "accent-icon-muted"
            }
          />
        </View>
      ) : null}
      <AppText
        selectable
        textRole="footnote"
        accessibilityLiveRegion="polite"
        className={cn(
          "min-w-0 flex-1",
          danger ? "text-danger-foreground" : "text-foreground",
          !props.floating && "font-t3-medium",
        )}
      >
        {props.message}
      </AppText>
      {props.onDismiss ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.dismissLabel ?? gt`Dismiss message`}
          onPress={props.onDismiss}
          hitSlop={10}
          className="min-h-6 min-w-6 items-center justify-center active:opacity-60"
        >
          <SymbolView
            name="xmark"
            size={14}
            tintColorClassName={danger ? "accent-danger-foreground" : "accent-icon-muted"}
          />
        </Pressable>
      ) : null}
    </View>
  );
  if (props.floating && Platform.OS === "ios")
    return (
      <GlassSurface className="p-4" style={{ borderRadius: 20 }}>
        {content}
      </GlassSurface>
    );
  return (
    <View
      className={cn(
        "rounded-2xl border px-3.5 py-3",
        danger ? "border-danger-border bg-danger" : "border-border bg-card",
        props.floating && "p-4",
      )}
    >
      {content}
    </View>
  );
}
