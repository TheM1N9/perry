// From T3 Code's apps/mobile/src/lib/native-glass-capability.ts, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
export function supportsNativeLiquidGlass(
  platform: string,
  nativeCapabilityAvailable: boolean,
): boolean {
  return platform === "ios" && nativeCapabilityAvailable;
}
