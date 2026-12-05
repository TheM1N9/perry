/**
 * A native action sheet for a choice that needs a second tap (Stop, Pause, Unpair): UIKit's on iPhone, the system
 * dialog on Android. Without a choice it only tells, with OK. `ask.web.tsx` draws one in the page, where React Native
 * Web has neither.
 */
import type { ReactNode } from "react";
import { ActionSheetIOS, Alert, Platform } from "react-native";

export type Ask = { title: string; message?: string; choice?: { label: string; destructive?: boolean }; onChoose?: () => void };

export function useAsk(): [(ask: Ask) => void, ReactNode] {
  return [show, null];
}

function show({ title, message, choice, onChoose }: Ask) {
  if (Platform.OS === "ios") {
    ActionSheetIOS.showActionSheetWithOptions(
      choice
        ? { title, message, options: [choice.label, "Cancel"], cancelButtonIndex: 1, ...(choice.destructive ? { destructiveButtonIndex: 0 } : {}) }
        : { title, message, options: ["OK"], cancelButtonIndex: 0 },
      (index) => { if (choice && index === 0) onChoose?.(); },
    );
    return;
  }
  Alert.alert(title, message, choice ? [
    { text: "Cancel", style: "cancel" },
    { text: choice.label, style: choice.destructive ? "destructive" : "default", onPress: onChoose },
  ] : [{ text: "OK" }]);
}
