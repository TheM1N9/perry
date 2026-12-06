// From T3 Code's apps/mobile/src/features/connection/ConnectionsNewRouteScreen.tsx (PairingScanCard, PairingInputRow), Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: no FrostedCutout (a native view Perry doesn't have), so the camera fills the card; Perry's words passed in, and "Pairing…" with T3's spinner while a scanned code pairs; the input row takes a fuller name for screen readers and its own capitalisation.
import { CameraView } from "expo-camera";
import { Pressable, StyleSheet, View } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import { cn } from "../../lib/cn";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput, type AppTextInputProps } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";

const SCAN_CARD_HEIGHT = 250;
const SCAN_RETICLE_SIZE = 150;
const SCAN_RETICLE_TOP = 36;
const SCAN_RETICLE_RADIUS = 28;

export function PairingScanCard(props: {
  readonly cameraActive: boolean;
  readonly onScan: (result: { readonly data: string }) => void;
  readonly onScanPress: () => void;
  readonly label: string;
  readonly hint: string;
  readonly busyLabel?: string;
  readonly disabled?: boolean;
}) {
  const light = useAppearancePreferences().themeAppearance === "light";
  const busy = Boolean(props.busyLabel);
  return (
    <Pressable
      accessibilityRole={props.cameraActive ? undefined : "button"}
      accessibilityLabel={props.cameraActive ? undefined : busy ? props.busyLabel : props.label}
      accessibilityState={{ disabled: Boolean(props.disabled || busy), busy }}
      disabled={props.cameraActive || props.disabled || busy}
      onPress={props.onScanPress}
      className={cn(
        "overflow-hidden rounded-[26px] border-continuous",
        light ? "bg-white" : "bg-black",
        props.disabled && "opacity-60",
      )}
      style={{ height: SCAN_CARD_HEIGHT }}
    >
      <Svg accessibilityElementsHidden height="100%" style={StyleSheet.absoluteFill} width="100%">
        <Defs>
          <RadialGradient id="pairing-scan-backdrop" cx="50%" cy="50%" r="50%">
            <Stop offset="0%" stopColor={light ? "#f4f4f5" : "#2e2e2e"} />
            <Stop offset="100%" stopColor={light ? "#d9d9dc" : "#0e0e0e"} />
          </RadialGradient>
        </Defs>
        <Rect fill="url(#pairing-scan-backdrop)" height="100%" width="100%" />
      </Svg>

      {props.cameraActive ? (
        <CameraView
          active
          facing="back"
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={props.onScan}
          style={StyleSheet.absoluteFill}
        />
      ) : null}

      <View
        pointerEvents="none"
        className="absolute inset-x-0 items-center gap-3.5 px-4"
        style={{ top: SCAN_RETICLE_TOP }}
      >
        <View
          className={cn(
            "items-center justify-center gap-2 border-continuous border-[3px]",
            light ? "border-black/70" : "border-white/80",
          )}
          style={{
            borderRadius: SCAN_RETICLE_RADIUS,
            height: SCAN_RETICLE_SIZE,
            width: SCAN_RETICLE_SIZE,
          }}
        >
          {props.cameraActive ? null : busy ? (
            <>
              <AppActivityIndicator colorClassName={light ? "accent-black/60" : "accent-white/70"} />
              <Text className={cn("font-t3-medium text-sm", light ? "text-black/70" : "text-white/80")}>
                {props.busyLabel}
              </Text>
            </>
          ) : (
            <>
              <SymbolView
                name="qrcode.viewfinder"
                size={44}
                tintColorClassName={light ? "accent-black/60" : "accent-white/70"}
                type="monochrome"
                weight="light"
              />
              <Text className={cn("font-t3-medium text-sm", light ? "text-black/70" : "text-white/80")}>
                Tap to scan
              </Text>
            </>
          )}
        </View>
        <Text className={cn("text-center text-sm", light ? "text-black/70" : "text-white/80")}>
          {props.hint}
        </Text>
      </View>
    </Pressable>
  );
}

export function PairingInputRow({
  label,
  accessibilityLabel,
  autoCapitalize = "none",
  ...inputProps
}: Omit<AppTextInputProps, "accessibilityLabel" | "className"> & {
  readonly label: string;
  readonly accessibilityLabel?: string;
}) {
  return (
    <View collapsable={false} className="min-h-[48px] flex-row items-center gap-3 px-4">
      <Text
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="w-20 text-base leading-[23px] text-foreground-muted"
      >
        {label}
      </Text>
      <AppTextInput
        {...inputProps}
        accessibilityLabel={accessibilityLabel ?? label}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        lineBreakModeIOS="middle"
        textAlignVertical="center"
        className="min-h-[48px] flex-1 self-stretch rounded-none border-0 bg-transparent p-0 text-base leading-[23px]"
      />
    </View>
  );
}
