/**
 * What Perry did for a reply, in T3 Code's run fold above it: "Worked for 2m · 5 steps", which opens to the steps
 * in T3's work-log rows (src/t3/features/threads). The steps are read only when the fold opens.
 */
import * as Haptics from "expo-haptics";
import { memo, useEffect, useState } from "react";
import { Platform, useWindowDimensions, View } from "react-native";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Work, WorkStep } from "@/convex/dashboard";
import { serverNow } from "~/perry/clock";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { useAppearancePreferences } from "~/t3/features/settings/appearance/AppearancePreferencesProvider";
import { RunFoldButton, RunFoldRow } from "~/t3/features/threads/ThreadFeed";
import { ShimmeringWorkContent } from "~/t3/features/threads/thread-work-log";
import { WorkLogBlock, WorkLogIconSlot, WorkLogLabel, WorkLogRows } from "~/t3/features/threads/work-log-layout";
import { deriveThreadWorkLogSizing } from "~/t3/lib/layout";
import { useUniwindTheme } from "~/t3/lib/useUniwindTheme";

/** How long something took, the way the dashboard says it: "<1s", "12s", "1m 5s". */
export function took(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return "<1s";
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function workLabel(work: Pick<Work, "startedAt" | "finishedAt" | "stepCount">): string {
  const time = took(Math.max(0, (work.finishedAt ?? work.startedAt) - work.startedAt));
  return `Worked for ${time}${work.stepCount ? ` · ${work.stepCount} ${work.stepCount === 1 ? "step" : "steps"}` : ""}`;
}

/** A fold is worth showing for a finished run that did something or said what it did. */
export function hasFold(work: Work | undefined): work is Work {
  return Boolean(work && work.status !== "running" && (work.stepCount > 0 || work.summary));
}

/**
 * The time now by Perry's clock (run times are Perry's), a second at a time while `active`; the timer stops when it
 * is not, and on unmount.
 */
export function useSecondClock(active: boolean): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (!active) return;
    setNow(serverNow());
    const timer = setInterval(() => setNow(serverNow()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** T3's work-row sizing, at the phone's text size. */
export function useWorkRowSizing() {
  const { appearance } = useAppearancePreferences();
  const { fontScale } = useWindowDimensions();
  return deriveThreadWorkLogSizing({ baseFontSize: appearance.baseFontSize, fontScale });
}

export const WorkFold = memo(function WorkFold({ work, serverKey }: { work: Work; serverKey: string }) {
  const iconColor = useUniwindTheme()["--color-icon-subtle"]!;
  const rowSizing = useWorkRowSizing();
  const [open, setOpen] = useState(false);
  const label = workLabel(work);
  const toggle = () => {
    if (Platform.OS !== "web") void Haptics.selectionAsync().catch(() => undefined);
    setOpen((before) => !before);
  };
  return (
    <RunFoldRow testID="work-fold">
      <RunFoldButton label={label} accessibilityLabel={`${label}. ${open ? "Hide" : "Show"} the steps`} expanded={open} loading={false}
        onToggle={toggle} rowSizing={rowSizing} iconColor={iconColor}>
        <Steps work={work} serverKey={serverKey} rowSizing={rowSizing} />
      </RunFoldButton>
    </RunFoldRow>
  );
});

function Steps({ work, serverKey, rowSizing }: { work: Work; serverKey: string; rowSizing: ReturnType<typeof deriveThreadWorkLogSizing> }) {
  const steps = useOptionalQuery(api.dashboard.getRunSteps, { key: serverKey, runIds: [work.runId] });
  if (steps.unavailable) return <Note>The steps aren't available from this Perry.</Note>;
  if (!steps.value) {
    // T3's loading rows, while the steps are read.
    return (
      <View accessibilityLabel="Loading the steps" className="gap-2 px-1 pb-2">
        {(["40%", "60%", "33%"] as const).map((width) => (
          <View key={width} className="flex-row items-center gap-2">
            <View className="size-3 rounded bg-subtle-strong" />
            <View className="h-2.5 rounded-full bg-subtle-strong" style={{ width }} />
          </View>
        ))}
      </View>
    );
  }
  const shown = steps.value.filter((step) => step.kind !== "commentary" && step.kind !== "plan");
  return (
    <View testID="work-steps" className="pb-2">
      {work.summary ? <Text className="px-1 pb-1.5 text-sm text-foreground-muted">{work.summary}</Text> : null}
      <WorkLogBlock>
        <WorkLogRows>
          {shown.map((step) => <StepRow key={step.id} step={step} rowSizing={rowSizing} />)}
        </WorkLogRows>
      </WorkLogBlock>
      {!shown.length ? <Note>{work.status === "running" ? "Working on it. Its steps show here as it takes them." : "No steps were kept for this reply."}</Note> : null}
    </View>
  );
}

/** A run's steps, listed open: the Board's work page shows them under "What it did", live while the run goes on. */
export function RunSteps({ work, serverKey }: { work: Work; serverKey: string }) {
  const rowSizing = useWorkRowSizing();
  return <Steps work={work} serverKey={serverKey} rowSizing={rowSizing} />;
}

function StepRow({ step, rowSizing }: { step: WorkStep; rowSizing: ReturnType<typeof deriveThreadWorkLogSizing> }) {
  const iconColor = useUniwindTheme()["--color-icon-subtle"]!;
  const failed = step.status === "error" || step.status === "declined";
  if (step.status === "running") {
    return (
      <View className="flex-row items-center gap-1.5 px-0.5" style={{ minHeight: rowSizing.estimatedRowHeight }}>
        <ShimmeringWorkContent icon="terminal" iconSubtleColor={iconColor} label={step.label} showIcon />
      </View>
    );
  }
  return (
    <View accessible className="flex-row items-center gap-1.5 px-0.5" style={{ minHeight: rowSizing.estimatedRowHeight }}>
      <WorkLogIconSlot>
        <SymbolView name={failed ? "exclamationmark.triangle" : "checkmark"} size={14} weight="medium"
          {...(failed ? { tintColorClassName: "accent-danger-foreground" } : { tintColor: iconColor })} type="monochrome" />
      </WorkLogIconSlot>
      <WorkLogLabel tone={failed ? "danger" : "default"}>{step.done}</WorkLogLabel>
      {step.durationMs !== undefined ? <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">{took(step.durationMs)}</Text> : null}
    </View>
  );
}

function Note({ children }: { children: string }) {
  return <Text className="px-1 pb-2 text-sm text-foreground-muted">{children}</Text>;
}
