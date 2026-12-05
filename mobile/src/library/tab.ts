import { Platform } from "react-native";

/** Whether the Library is a tab here: not yet on Android, whose tab bar holds five; it comes with four tabs (PR8). */
export const LIBRARY_TAB = Platform.OS !== "android";
