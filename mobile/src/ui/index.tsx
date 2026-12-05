/** The few building blocks the screens share. Text scales with Dynamic Type; touch targets are at least 44. */
import { useRouter, type ErrorBoundaryProps } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text as NativeText, TextInput, View, type TextInputProps, type TextProps } from "react-native";
import { usePerry } from "~/perry/provider";
import { EmptyState } from "~/t3/components/ui/EmptyState";
import { font, radius, size, space, TARGET, useColors } from "~/theme";

type Variant = "title" | "heading" | "body" | "muted" | "mono" | "error";

export function Text({ variant = "body", style, ...props }: TextProps & { variant?: Variant }) {
  const colors = useColors();
  const styles = {
    title: { ...font("semibold"), fontSize: size.xl, color: colors.foreground },
    heading: { ...font("semibold"), fontSize: size.base, color: colors.foreground },
    body: { ...font("regular"), fontSize: size.base, color: colors.foreground },
    muted: { ...font("regular"), fontSize: size.sm, color: colors.mutedForeground },
    mono: { ...font("mono"), fontSize: size.sm, color: colors.foreground },
    error: { ...font("medium"), fontSize: size.sm, color: colors.destructive },
  } as const;
  return <NativeText accessibilityRole={variant === "title" || variant === "heading" ? "header" : undefined} {...props} style={[styles[variant], style]} />;
}

export function Button({ label, onPress, variant = "primary", busy = false, disabled = false }: {
  label: string; onPress: () => void; variant?: "primary" | "secondary" | "destructive"; busy?: boolean; disabled?: boolean;
}) {
  const colors = useColors();
  const background = variant === "primary" ? colors.primary : colors.secondary;
  const color = variant === "primary" ? colors.primaryForeground : variant === "destructive" ? colors.destructive : colors.foreground;
  const off = busy || disabled;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: off, busy }} disabled={off} onPress={onPress}
      style={({ pressed }) => [styles.button, { backgroundColor: background, opacity: off ? 0.5 : pressed ? 0.8 : 1 }]}>
      {busy ? <ActivityIndicator color={color} /> : null}
      <NativeText style={[font("medium"), { fontSize: size.md, color }]}>{label}</NativeText>
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const colors = useColors();
  return (
    <View style={{ gap: space[2] }}>
      <Text variant="muted">{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={colors.mutedForeground} autoCapitalize="none" autoCorrect={false} {...props}
        style={[styles.input, font("regular"), { color: colors.foreground, borderColor: colors.input, backgroundColor: colors.card }]} />
    </View>
  );
}

export function Notice({ tone = "warning", message, children }: { tone?: "warning" | "quiet"; message: string; children?: ReactNode }) {
  const colors = useColors();
  return (
    <View accessibilityRole="alert" style={[styles.notice, { backgroundColor: tone === "warning" ? colors.warningSoft : colors.muted }]}>
      <Text style={{ color: tone === "warning" ? colors.warning : colors.foreground }}>{message}</Text>
      {children}
    </View>
  );
}

/** How long "Trying…" shows after Try again, however soon the answer comes, so the tap is seen to have done something. */
const TRYING_MS = 1_200;

/** Try again, and whether it was just tapped (`trying`, for a second or so). */
export function useTryAgain(): [boolean, () => void] {
  const { retry } = usePerry();
  const [trying, setTrying] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const tryAgain = useCallback(() => {
    clearTimeout(timer.current);
    setTrying(true);
    retry();
    timer.current = setTimeout(() => setTrying(false), TRYING_MS);
  }, [retry]);
  return [trying, tryAgain];
}

/** What is wrong with the connection, above whatever was last shown. */
export function ConnectionBanner() {
  const { connection, unpair } = usePerry();
  const [trying, retry] = useTryAgain();
  switch (connection.status) {
    case "online":
      return null;
    case "connecting":
      return <Notice tone="quiet" message="Connecting to Perry…" />;
    case "restarting":
      // What was last shown stays; sends wait for the connection (E15).
      return <Notice message="Perry is restarting. It reconnects on its own."><Button variant="secondary" label={trying ? "Trying…" : "Try again"} busy={trying} onPress={retry} /></Notice>;
    case "offline":
      return <Notice message={connection.reason}>{connection.cause === "phone" ? null : <Button variant="secondary" label={trying ? "Trying…" : "Try again"} busy={trying} onPress={retry} />}</Notice>;
    case "outdated":
      return <Notice message={connection.reason}><Button variant="secondary" label={trying ? "Checking…" : "Check again"} busy={trying} onPress={retry} /></Notice>;
    case "unauthorized":
      return <Notice message={connection.reason}><Button variant="secondary" label="Pair again" onPress={() => void unpair()} /></Notice>;
  }
}

/** A scrolling screen under a native header, with the connection banner on top. */
export function Screen({ children, banner = true }: { children: ReactNode; banner?: boolean }) {
  const colors = useColors();
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: colors.background }} contentContainerStyle={styles.screen}>
      {banner ? <ConnectionBanner /> : null}
      {children}
    </ScrollView>
  );
}

/** Nothing to show yet: T3 Code's empty state (src/t3), what to do about it below. */
export function Empty({ title, message, children }: { title: string; message: string; children?: ReactNode }) {
  return <View style={styles.empty}><EmptyState variant="plain" title={title} detail={message} action={children ? <View style={styles.actions}>{children}</View> : undefined} /></View>;
}

export function Loading({ label }: { label: string }) {
  const colors = useColors();
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} style={styles.empty}>
      <ActivityIndicator color={colors.primary} />
      <Text variant="muted">{label}</Text>
    </View>
  );
}

/** A titled line in a list. */
export function Row({ title, detail }: { title: string; detail?: string }) {
  const colors = useColors();
  return (
    <View accessible style={[styles.row, { borderBottomColor: colors.border }]}>
      <Text numberOfLines={2}>{title}</Text>
      {detail ? <Text variant="muted" selectable>{detail}</Text> : null}
    </View>
  );
}

/** A route's error boundary: what failed, and another go (which asks the server again). */
export function ScreenError({ error, retry }: ErrorBoundaryProps) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  return (
    <Screen>
      <Empty title="Something went wrong" message={error.message}>
        <Button label="Try again" busy={retrying} onPress={() => { setRetrying(true); void retry().finally(() => setRetrying(false)); }} />
        {router.canGoBack() ? <Button variant="secondary" label="Back" onPress={() => router.back()} /> : null}
      </Empty>
    </Screen>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: TARGET, minWidth: TARGET, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space[2], paddingHorizontal: space[4], paddingVertical: space[2], borderRadius: radius.lg },
  input: { minHeight: TARGET, borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: space[3], paddingVertical: space[2], fontSize: size.base },
  notice: { padding: space[3], gap: space[2], borderRadius: radius.lg },
  // Wide screens (an iPad running the phone app, the web check) keep a phone's measure.
  screen: { flexGrow: 1, width: "100%", maxWidth: 640, alignSelf: "center", padding: space[4], gap: space[4] },
  empty: { flexGrow: 1, alignItems: "center", justifyContent: "center", gap: space[2], paddingVertical: space[8] },
  actions: { gap: space[2] },
  row: { minHeight: TARGET, justifyContent: "center", gap: space[1], paddingVertical: space[3], borderBottomWidth: StyleSheet.hairlineWidth },
});
