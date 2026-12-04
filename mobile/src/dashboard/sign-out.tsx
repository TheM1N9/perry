/**
 * Ends the dashboard's sign-in before unpairing. Its cookie is the web view's
 * own, which only a web view can change, so a blank one at Perry's address asks
 * Perry to clear it. Mount it only while the server is verified: the request
 * carries that cookie.
 */
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { SIGN_OUT_SCRIPT } from "./page";

/** Unpairing goes ahead after this, answered or not. */
const WAIT_MS = 3_000;

export function DashboardSignOut({ server, onDone }: { server: string; onDone: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onDone, WAIT_MS);
    return () => clearTimeout(timer);
  }, [onDone]);
  return (
    <View style={styles.hidden} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {/* The library types its extra props as `undefined`, which leaves none; `object` adds none. */}
      <WebView<object> source={{ html: "<!doctype html>", baseUrl: `${server}/` }} originWhitelist={["*"]}
        injectedJavaScript={SIGN_OUT_SCRIPT} onMessage={onDone} />
    </View>
  );
}

const styles = StyleSheet.create({ hidden: { width: 0, height: 0, overflow: "hidden" } });
