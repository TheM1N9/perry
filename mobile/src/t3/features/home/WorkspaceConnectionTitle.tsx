// From T3 Code's apps/mobile/src/features/home/WorkspaceConnectionTitle.tsx, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: the status comes as a prop (Perry's screen waits its own delay before giving one) in place of T3's
// workspace context and provider; a status can name its own symbol (Perry's pause); no environment settings to
// open; the navbar size only.
import { useEffect, useState, type ReactNode } from "react";
import { Animated, Platform, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";

const FADE_IN_MS = 250;

/** What the header says in the brand's place while something is wrong, and whether a spinner goes with it. */
export type WorkspaceConnectionStatus = { readonly label: string; readonly showsProgress: boolean; readonly icon?: AppSymbolName };

/** Native-driver animation blanks views re-hosted in RNSScreenStackHeaderSubview; use the JS style path. */
function StatusFadeIn(props: { readonly children: ReactNode }) {
  const [opacity] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const animation = Animated.timing(opacity, { duration: FADE_IN_MS, toValue: 1, useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [opacity]);
  return <Animated.View style={{ alignItems: "center", flexDirection: "row", opacity }}>{props.children}</Animated.View>;
}

export function WorkspaceConnectionTitle(props: { readonly brand: ReactNode; readonly status: WorkspaceConnectionStatus | null }) {
  const { status } = props;
  const { scale } = useAndroidControlSizing();
  if (status === null) return <>{props.brand}</>;
  return (
    <StatusFadeIn>
      <View
        accessible
        accessibilityRole="header"
        accessibilityLabel={status.label}
        className="flex-row items-center gap-2"
        style={[{ flexShrink: 1 }, Platform.OS === "android" && { gap: 7 * scale }]}
      >
        {status.showsProgress ? (
          <AppActivityIndicator colorClassName="accent-icon-muted" size={Platform.OS === "android" ? Math.round(20 * scale) : "small"} />
        ) : (
          <SymbolView name={status.icon ?? "wifi.slash"} size={Math.round(15 * scale)} tintColorClassName="accent-icon-muted" type="monochrome" />
        )}
        <Text className="font-t3-bold text-foreground-muted" numberOfLines={1} style={{ flexShrink: 1, fontSize: 16 * scale }}>
          {status.label}
        </Text>
      </View>
    </StatusFadeIn>
  );
}
