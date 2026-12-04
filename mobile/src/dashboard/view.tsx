/**
 * The full dashboard in a web view, signed in as this phone (page.ts), so it
 * runs with the phone's scope: what the phone may not do, the dashboard says is
 * "Not available on this device" (E12, E58). The session cookie is kept by the
 * system's web view across restarts.
 */
import { router, Stack, useFocusEffect, useIsFocused, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Linking, Platform, Pressable, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-screens/experimental";
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from "react-native-webview";
import type { ShouldStartLoadRequest } from "react-native-webview/lib/WebViewTypes";
import { usePerry } from "~/perry/provider";
import { font, size, space, TARGET, useColors } from "~/theme";
import { Button, ConnectionBanner, Empty, Loading, Notice, Text } from "~/ui";
import { dashboardPath, destination, meetingPath, pageMessage, pageScript, signInUrl } from "./page";
import { shareFile } from "./share";

/**
 * Left unseen this long, the page is let go: it holds a live connection and
 * redraws on every change. Coming back loads it again where it was.
 */
const KEEP_UNSEEN_MS = 5 * 60_000;

export function DashboardView() {
  const { session, connection, retry } = usePerry();
  const { url: server, key } = session!.server;
  const { gate } = session!;
  const colors = useColors();
  const web = useRef<WebView<object>>(null);
  const path = useRef("/");
  const canGoBack = useRef(false);
  const [token] = useState(() => `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`);
  /** A new number loads the page afresh, signing in again. */
  const [load, setLoad] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // The key goes only to an address that has shown it is the paired Perry (E10): the connection opens the
  // gate once it has. Once it has, a dropped connection leaves what was last shown in place (E15); another
  // Perry answering takes it away.
  const [verified, setVerified] = useState<string | null>(null);
  const focused = useIsFocused();
  const [released, setReleased] = useState(false);
  if (focused && released) setReleased(false);
  if (!released && verified !== server && connection.status === "online" && gate.calls) setVerified(server);
  if (verified !== null && (connection.status === "unauthorized" || connection.status === "outdated")) setVerified(null);
  useEffect(() => {
    if (focused) return;
    // Perry is looked for again before the page comes back.
    const timer = setTimeout(() => { setReleased(true); setVerified(null); }, KEEP_UNSEEN_MS);
    return () => clearTimeout(timer);
  }, [focused]);

  const shown = verified === server && !released;
  // A page that is let go, or another server's, has no history left to go back through.
  useEffect(() => { if (!shown) canGoBack.current = false; }, [shown]);

  // Read again for each page that is mounted (`load`, `shown`), at the path last seen.
  const source = useMemo(() => ({ uri: signInUrl(server, key, path.current) }), [server, key, load, shown]);
  const script = useMemo(() => pageScript(token), [token]);

  const reload = useCallback(() => {
    setProblem(null);
    // Signing in again needs the server to have shown who it is; until it has, look for it.
    if (connection.status !== "online" || !gate.calls) { retry(); return; }
    setFailure(null);
    canGoBack.current = false;
    setLoad((count) => count + 1);
  }, [connection, gate, retry]);

  // The system ends a page's process to free memory, leaving it blank: load another, once Perry is verified.
  const revive = useCallback(() => {
    canGoBack.current = false;
    // Dropped here and put back above in the same go while Perry is reachable.
    setVerified(null);
    setLoad((count) => count + 1);
  }, []);

  // A "meeting notes ready" notification opens `/dashboard?meeting=<id>`: load that meeting's page, and drop
  // the parameter so the same notification can open it again.
  const { meeting } = useLocalSearchParams<{ meeting?: string }>();
  useEffect(() => {
    if (meeting === undefined) return;
    const page = meetingPath(meeting);
    if (page) {
      path.current = page;
      canGoBack.current = false;
      setFailure(null);
      setLoad((count) => count + 1);
    }
    router.setParams({ meeting: undefined });
  }, [meeting]);

  // Android's back goes back in the dashboard first, only while this tab is the one shown.
  useFocusEffect(useCallback(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!canGoBack.current || !web.current) return false;
      web.current.goBack();
      return true;
    });
    return () => subscription.remove();
  }, []));

  const outside = useCallback((address: string) => {
    Linking.openURL(address).catch(() => setProblem("This phone has no app that opens that link."));
  }, []);

  const save = useCallback((address: string) => {
    web.current?.injectJavaScript(`window.__perrySave && window.__perrySave(${JSON.stringify(address)}); true;`);
  }, []);

  const onNavigate = useCallback((request: ShouldStartLoadRequest) => {
    // A frame inside the page (a PDF preview, an answer's sandbox) loads what the dashboard's own policy allows.
    if (request.isTopFrame === false) return true;
    switch (destination(request.url, server)) {
      case "stay":
      case "inline": return true;
      // Android does not say which frame is asking, so a file there is left to load (a PDF preview is a frame).
      case "file": if (request.isTopFrame !== true) return true; save(request.url); return false;
      case "browser": outside(request.url); return false;
      case "block": return false;
    }
  }, [server, save, outside]);

  /** A link that asked for a new window. */
  const onOpenWindow = useCallback((event: { nativeEvent: { targetUrl: string } }) => {
    const target = event.nativeEvent.targetUrl;
    switch (destination(target, server)) {
      case "stay": web.current?.injectJavaScript(`location.assign(${JSON.stringify(target)}); true;`); break;
      case "file": save(target); break;
      case "inline": if (!target.startsWith("about:")) save(target); break;
      case "browser": outside(target); break;
    }
  }, [server, save, outside]);

  const onNavigationStateChange = useCallback((state: WebViewNavigation) => {
    canGoBack.current = state.canGoBack;
    const here = dashboardPath(state.url, server);
    if (here && !here.startsWith("/api/")) path.current = here;
  }, [server]);

  const onMessage = useCallback((event: WebViewMessageEvent) => {
    const message = pageMessage(event.nativeEvent.data, token);
    if (!message) return;
    if (message.type === "perry-file-failed") { setProblem(message.reason); return; }
    setProblem(null);
    // A second file while the share sheet is open is refused by the system; the sheet already up stays.
    shareFile(message).catch((error: unknown) => setProblem(error instanceof Error ? error.message : String(error)));
  }, [token]);

  const header = (
    <Stack.Screen options={{ headerRight: () => (
      <Pressable accessibilityRole="button" accessibilityLabel="Reload the dashboard" onPress={reload} style={styles.reload}>
        <Text style={[font("medium"), { color: colors.primary, fontSize: size.md }]}>Reload</Text>
      </Pressable>
    ) }} />
  );

  let body;
  if (!shown) {
    body = released ? null : <View style={styles.pad}><ConnectionBanner /><Loading label="Waiting for Perry" /></View>;
  } else if (failure) {
    body = (
      <View style={styles.pad}>
        <ConnectionBanner />
        <Empty title="The dashboard didn't load" message={failure}><Button label="Try again" onPress={reload} /></Empty>
      </View>
    );
  } else {
    body = (
      <>
        {connection.status !== "online" && connection.status !== "connecting" ? <View style={styles.banner}><ConnectionBanner /></View> : null}
        {problem ? <View style={styles.banner}><Notice message={problem}><Button variant="secondary" label="Dismiss" onPress={() => setProblem(null)} /></Notice></View> : null}
        {/* The library types its extra props as `undefined`, which leaves none; `object` adds none. */}
        <WebView<object>
          key={`${server}\n${load}`}
          ref={web}
          source={source}
          style={{ backgroundColor: colors.background }}
          // Every address is decided in onNavigate; the default would hand blob: frames to the system.
          originWhitelist={["*"]}
          onShouldStartLoadWithRequest={onNavigate}
          onOpenWindow={onOpenWindow}
          onNavigationStateChange={onNavigationStateChange}
          injectedJavaScript={script}
          onMessage={onMessage}
          // iOS has pull to refresh; Android's web view has none, so the header has Reload.
          pullToRefreshEnabled={Platform.OS === "ios"}
          allowsBackForwardNavigationGestures
          allowsInlineMediaPlayback
          startInLoadingState
          renderLoading={() => <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}><Loading label="Opening the dashboard" /></View>}
          // Handlers of our own: the default ones log the failed address, which can hold the key (E11).
          onError={(event) => { event.preventDefault(); setFailure(event.nativeEvent.description || "Perry could not be reached."); }}
          onHttpError={(event) => { if (event.nativeEvent.statusCode >= 500) setFailure(`Perry answered ${event.nativeEvent.statusCode}. It may be restarting.`); }}
          onContentProcessDidTerminate={revive}
          onRenderProcessGone={revive}
        />
      </>
    );
  }

  return (
    <SafeAreaView edges={{ bottom: Platform.OS === "ios" }} style={[styles.fill, { backgroundColor: colors.background }]}>
      {header}
      {body}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  pad: { flex: 1, padding: space[4], gap: space[4] },
  banner: { padding: space[2] },
  reload: { minHeight: TARGET, minWidth: TARGET, alignItems: "center", justifyContent: "center", paddingHorizontal: space[2] },
});
