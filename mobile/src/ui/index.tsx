/**
 * The few building blocks the screens share, each T3 Code's own piece (src/t3) under the name the screens already use:
 * text in T3's roles, T3's Button and Notice, its empty state and spinner, and the connection's banner and a route's
 * error screen built from them. Text scales with Dynamic Type; touch targets are at least 44.
 */
import { useIsFocused, useRouter, type ErrorBoundaryProps } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ScrollView, View, type TextProps } from "react-native";
import { usePerry } from "~/perry/provider";
import { AppActivityIndicator } from "~/t3/components/ui/AppActivityIndicator";
import { AppText } from "~/t3/components/ui/AppText";
import { Button as T3Button } from "~/t3/components/ui/Button";
import { EmptyState } from "~/t3/components/ui/EmptyState";
import { Notice as T3Notice } from "~/t3/components/ui/Notice";
import { cn } from "~/t3/lib/cn";

type Variant = "title" | "heading" | "body" | "muted" | "mono" | "error";

const TEXT: Record<Variant, string> = {
  title: "font-t3-bold text-xl text-foreground",
  heading: "font-t3-semibold text-base text-foreground",
  body: "text-base text-foreground",
  muted: "text-sm text-foreground-muted",
  mono: "font-mono text-sm text-foreground",
  error: "font-t3-medium text-sm text-danger-foreground",
};

/** T3's AppText in one of the few roles the screens use. */
export function Text({ variant = "body", className, ...props }: TextProps & { variant?: Variant; className?: string }) {
  return <AppText accessibilityRole={variant === "title" || variant === "heading" ? "header" : undefined} {...props} className={cn(TEXT[variant], className)} />;
}

/** T3's Button: primary filled, secondary outlined, destructive in the danger colours. */
export function Button({ label, onPress, variant = "primary", busy = false, disabled = false }: {
  label: string; onPress: () => void; variant?: "primary" | "secondary" | "destructive"; busy?: boolean; disabled?: boolean;
}) {
  return <T3Button label={label} onPress={onPress} loading={busy} disabled={disabled} tone={variant === "primary" ? "primary" : variant === "destructive" ? "danger" : "outline"} />;
}

/**
 * T3's Notice, with what can be done about it under it. Read out by VoiceOver only on the screen in front: the tabs
 * kept behind it each hold the same connection banner.
 */
export function Notice({ tone = "warning", message, children }: { tone?: "warning" | "quiet"; message: string; children?: ReactNode }) {
  const focused = useIsFocused();
  return (
    <View accessibilityRole="alert" className="gap-2.5">
      <T3Notice message={message} announce={focused} icon={tone === "warning" ? "exclamationmark.triangle" : "info.circle"} />
      {children ? <View className="flex-row flex-wrap gap-2 px-1">{children}</View> : null}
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
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
      className="flex-1 bg-screen" contentContainerClassName="w-full max-w-[640px] grow gap-4 self-center px-4 pb-10 pt-3">
      {banner ? <ConnectionBanner /> : null}
      {children}
    </ScrollView>
  );
}

/** Nothing to show yet: T3 Code's empty state, what to do about it below. */
export function Empty({ title, message, children }: { title: string; message: string; children?: ReactNode }) {
  return <View className="grow items-center justify-center py-12"><EmptyState variant="plain" title={title} detail={message} action={children ? <View className="items-center gap-2">{children}</View> : undefined} /></View>;
}

/** Waiting on something with nothing to show yet: T3's spinner, and what it waits for, muted. */
export function Loading({ label }: { label: string }) {
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} className="grow items-center justify-center gap-3 py-12">
      <AppActivityIndicator colorClassName="accent-icon-muted" />
      <AppText className="text-sm text-foreground-muted">{label}</AppText>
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
        <T3Button label="Try again" tone="primary" loading={retrying} onPress={() => { setRetrying(true); void retry().finally(() => setRetrying(false)); }} />
        {router.canGoBack() ? <T3Button label="Back" tone="outline" onPress={() => router.back()} /> : null}
      </Empty>
    </Screen>
  );
}
