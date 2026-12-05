/** In a browser, a plain scrolling page: there is no keyboard over it to keep clear of (scroll.tsx). */
import type { ReactNode } from "react";
import { ScrollView } from "react-native";
import { PAGE } from "./scroll.shared";

export function KeyboardScroll({ children }: { children: ReactNode }) {
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={PAGE}>{children}</ScrollView>;
}
