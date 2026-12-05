/**
 * A page that scrolls and keeps the field being typed in, and what follows it (a box's Send), above the keyboard:
 * react-native-keyboard-controller's KeyboardAwareScrollView, as T3 keeps its forms clear of the keyboard. The
 * browser has no such keyboard (scroll.web.tsx).
 */
import type { ReactNode } from "react";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { PAGE } from "./scroll.shared";

/** Room kept under the focused field, so the button under it shows too. */
const BELOW_FIELD = 96;

export function KeyboardScroll({ children }: { children: ReactNode }) {
  return (
    <KeyboardAwareScrollView bottomOffset={BELOW_FIELD} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" contentContainerStyle={PAGE}>
      {children}
    </KeyboardAwareScrollView>
  );
}
