/**
 * The full dashboard in a web view, signed in as this phone (page.ts), so it
 * runs with the phone's scope: what the phone may not do, the dashboard says is
 * "Not available on this device" (E12, E58). The session cookie is kept by the
 * system's web view across restarts.
 */
import { router, Stack, useFocusEffect, useIsFocused, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, BackHandler, Linking, Platform, Pressable, StyleSheet, View } from "react-native";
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
/** With the app in the background, sooner: the page's live connection is one of the few Perry allows, and the app keeps one (E18). */
const KEEP_IN_BACKGROUND_MS = 15_000;

/** Whether the app is in the foreground. */
function useForeground() {
  const [foreground, setForeground] = useState(AppState.currentState !== "background");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => setForeground(state !== "background"));
    return () => subscription.remove();
  }, []);
  return foreground;
}

export function DashboardView() {
  const { session, connection, retry } = usePerry();
  const { url: server, key } = session!.server;
  const { gate } = session!;
  const colors = useColors();
  const web = useRef<WebView<object>>(null);
  const path = useRef("/");
  const canGoBack = useRef(false);
  const [token] = useState(() => `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`);
  /** A new number asks for the page to be loaded afresh, signing in again. */
  const [load, setLoad] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  /**
   * The server at this address has shown just now that it is the paired Perry (E10): the connection opens the
   * gate once it has, and shuts it whenever it looks again, while it can still read "online".
   */
  const reachable = connection.status === "online" && gate.calls;
  /**
   * The page last loaded. Its source holds the key, so it is only made while `reachable`; every way of loading
   * (first, Reload, a meeting, a page the system ended) asks with `load` and waits here until then. A page
   * already loaded stays through a dropped connection (E15); another Perry answering takes it away.
   */
  const [page, setPage] = useState<{ server: string; load: number; source: { uri: string } } | null>(null);
  const foreground = useForeground();
  const focused = useIsFocused() && foreground;
  const [released, setReleased] = useState(false);
  if (focused && released) setReleased(false);
  const current = page !== null && page.server === server && page.load === load;
  if (!released && !current && reachable) setPage({ server, load, source: { uri: signInUrl(server, key, path.current) } });
  if (page !== null && (connection.status === "unauthorized" || connection.status === "outdated")) setPage(null);
  useEffect(() => {
    if (focused) return;
    // Perry is looked for again before the page comes back.
    const timer = setTimeout(() => { setReleased(true); setPage(null); }, foreground ? KEEP_UNSEEN_MS : KEEP_IN_BACKGROUND_MS);
    return () => clearTimeout(timer);
  }, [focused, foreground]);

  const shown = current && !released;
  // A page that is let go, or waited for, has no history to go back through.
  useEffect(() => { if (!shown) canGoBack.current = false; }, [shown]);

  const script = useMemo(() => pageScript(token), [token]);

  const reload = useCallback(() => {
    setProblem(null);
    const now = connection.status === "online" && gate.calls;
    if (!now) {
      retry();
      // The last page stays up while Perry is away (E15). A failed one is loaded again once Perry is back.
      if (!failure) return;
    }
    setFailure(null);
    canGoBack.current = false;
    setLoad((count) => count + 1);
  }, [connection, gate, retry, failure]);

  // The system ends a page's process to free memory, leaving it blank: load another.
  const revive = useCallback(() => {
    canGoBack.current = false;
    setLoad((count) => count + 1);
  }, []);

  // A "meeting notes ready" notification opens `/dashboard?meeting=<id>`: load that meeting's page, and drop
  // the parameter so the same notification can open it again.
  const { meeting } = useLocalSearchParams<{ meeting?: string }>();
  useEffect(() => {
    if (meeting === undefined) return;
    const target = meetingPath(meeting);
    if (target) {
      path.current = target;
      canGoBack.current = false;
      setFailure(null);
      setLoad((count) => count + 1);
    }
    router.setParams({ meeting: undefined });
  }, [meeting]);

  // Android's back goes back in the dashboard first, only while this page is the one shown.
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
  if (!page || !shown) {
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
          key={`${page.server}\n${page.load}`}
          ref={web}
          source={page.source}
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
