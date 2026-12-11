/**
 * A chat's settings, from the logo in its composer: the model that answers, how long it thinks, what it may do and,
 * with a choice of computers, where it runs. Each choice counts at once and the sheet stays until it is closed.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useConvex, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ACCESS_HINTS, ACCESS_LABELS, ACCESSES, enginesOf, modelsOf, type ModelOption } from "@/convex/lib/commands";
import { ENGINE_LABELS, type EngineKind } from "@/convex/lib/engines";
import { errorText } from "@/lib/format";
import { EngineIcon } from "~/chats/engine-icon";
import { outboxFor, useOutbox } from "~/chats/outbox";
import { levelName, modelName, useChatPicks } from "~/chats/picks";
import { usePerry } from "~/perry/provider";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { ListSection } from "~/t3/components/ui/ListSection";
import { RadioIndicator } from "~/t3/components/ui/RadioIndicator";
import { RowPressable } from "~/t3/components/ui/RowPressable";
import { SegmentedControl } from "~/t3/components/ui/SegmentedControl";

export { ScreenError as ErrorBoundary } from "~/ui";

/** An engine with more models than this shows the first few, and the rest when asked. */
const FEW = 5;
/** Side by side, the choices share the sheet's width, less its sides; a name takes about this much of it per letter. */
const MAX_SEGMENTS = 5;
const SIDES = 32;
const LETTER = 6.4;
const ANY = "any";

export default function ChatSettings() {
  const { chat: param = "new" } = useLocalSearchParams<{ chat: string }>();
  const id = param === "new" ? undefined : param as Id<"conversations">;
  const { session, connection } = usePerry();
  const { key } = session!.server;
  const chat = useOptionalQuery(api.dashboard.getChat, id ? { key, id } : "skip").value;
  const outbox = outboxFor(session!.server, useConvex());
  useOutbox(outbox);
  const settings = useChatPicks(session!.server, id, chat, id && outbox.picksOf(id));
  const [problem, setProblem] = useState("");
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { models, engine, model, levels, level, access, computers, computer } = settings;
  // An open chat's settings are Perry's to change; a new chat's are the phone's until it is sent.
  const locked = Boolean(id) && (connection.status !== "online" || !chat);
  const apply = (change: Promise<void>) => { setProblem(""); change.catch((cause: unknown) => setProblem(errorText(cause))); };
  const places = [...(id ? [] : [{ value: ANY, label: "Any" }]), ...computers.map((item) => ({ value: item.id as string, label: item.name }))];
  const pickPlace = (value: string) => apply(settings.pickComputer(computers.find((item) => item.id === value)?.id));
  const place = computer?.id ?? ANY;

  return (
    <View testID="chat-settings" collapsable={false} className={Platform.OS === "android" ? "flex-1 bg-sheet-solid" : "bg-sheet-solid"}>
      {/* Over the list, so Close stays in reach however long it is. */}
      <View className="flex-row items-center justify-between px-4 pb-[14px] pl-5" style={{ paddingTop: 14 + (Platform.OS === "android" ? insets.top : 0) }}>
        <Text accessibilityRole="header" className="font-t3-bold text-lg text-foreground">Chat settings</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => router.back()} hitSlop={6} className="size-[36px] items-center justify-center rounded-full bg-subtle-strong active:opacity-60">
          <SymbolView name="xmark" size={15} weight="semibold" tintColorClassName="accent-icon" type="monochrome" />
        </Pressable>
      </View>
      <ScrollView style={Platform.OS === "android" ? { flex: 1 } : { flexGrow: 0, maxHeight: height * 0.86 - 64 }} contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }} contentContainerClassName="gap-[14px] px-4">
        {locked && connection.status !== "online" ? <Text className="px-1 text-sm text-foreground-muted">You can change these once Perry is connected.</Text> : null}
        {problem ? <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">{problem}</Text> : null}

        {enginesOf(models).map((kind) => (
          <EngineModels key={kind} engine={kind} models={modelsOf(models, kind)} picked={kind === engine ? model : undefined} disabled={locked} onPick={(next) => apply(settings.pickModel(next))} />
        ))}

        {levels.length ? (
          <Choices title="Thinking" options={levels.map((value) => ({ value, label: levelName(value) }))} selected={level} disabled={locked} onSelect={(value) => apply(settings.pickLevel(value))} />
        ) : null}

        {access ? (
          <View className="gap-2">
            <Choices title="Access" options={ACCESSES.map((value) => ({ value, label: ACCESS_LABELS[value] }))} selected={access} disabled={locked} onSelect={(value) => apply(settings.pickAccess(value))} />
            <Text className={access === "full" ? "px-1 text-sm text-warning-foreground" : "px-1 text-sm text-foreground-muted"}>{ACCESS_HINTS[access]}</Text>
          </View>
        ) : null}

        {computers.length ? (
          // A chat moves between replies, not during one.
          <Choices title="Runs on" options={places} selected={place} disabled={locked || Boolean(chat?.isRunning)} onSelect={pickPlace} />
        ) : null}
      </ScrollView>
    </View>
  );
}

function Tick({ on }: { on: boolean }) {
  return (
    <View className="size-6 items-center justify-center">
      {Platform.OS === "android" ? <RadioIndicator selected={on} />
        : on ? <SymbolView name="checkmark" size={16} tintColorClassName="accent-primary-text" type="monochrome" weight="semibold" /> : null}
    </View>
  );
}

function Row({ label, engine, selected, disabled, last, onPress }: { label: string; engine?: EngineKind; selected: boolean; disabled: boolean; last: boolean; onPress: () => void }) {
  return (
    <RowPressable accessibilityRole="radio" accessibilityLabel={engine ? `${ENGINE_LABELS[engine]} ${label}` : label} accessibilityState={{ checked: selected, disabled }} disabled={disabled} onPress={onPress} className="bg-grouped-card">
      <View className="min-h-[44px] flex-row items-center gap-3 px-[14px] py-[7px]" style={{ opacity: disabled && !selected ? 0.5 : 1 }}>
        {engine ? <EngineIcon engine={engine} size={18} /> : null}
        <Text className="min-w-0 flex-1 text-base text-foreground">{label}</Text>
        <Tick on={selected} />
      </View>
      {last ? null : <View className="absolute bottom-0 right-0 h-px bg-separator" style={{ left: engine ? 46 : 14 }} />}
    </RowPressable>
  );
}

function EngineModels({ engine, models, picked, disabled, onPick }: { engine: EngineKind; models: ModelOption[]; picked?: ModelOption; disabled: boolean; onPick: (model: ModelOption) => void }) {
  const [all, setAll] = useState(false);
  // The one in use is always among the few.
  const few = models.slice(0, FEW);
  const shown = all || models.length <= FEW + 1 ? models : picked && !few.some((item) => item.id === picked.id) ? [picked, ...few.slice(0, FEW - 1)] : few;
  const more = models.length - shown.length;
  return (
    // No visible engine name: each row carries the engine's logo, and says the engine's name to a screen reader.
    <View>
      <ListSection>
        {shown.map((item, index) => <Row key={item.id} label={modelName(item)} engine={engine} selected={picked?.id === item.id} disabled={disabled} last={!more && index === shown.length - 1} onPress={() => onPick(item)} />)}
        {more ? (
          <RowPressable accessibilityRole="button" accessibilityLabel={`${more} more ${ENGINE_LABELS[engine]} models`} onPress={() => setAll(true)} className="bg-grouped-card">
            <View className="min-h-[44px] justify-center px-[14px]" style={{ paddingLeft: 46 }}><Text className="text-base text-foreground-muted">{more} more</Text></View>
          </RowPressable>
        ) : null}
      </ListSection>
    </View>
  );
}

/** One of a few: side by side while they fit, else a list with a tick. */
function Choices<Value extends string>({ title, options, selected, disabled, onSelect }: { title: string; options: Array<{ value: Value; label: string }>; selected?: Value; disabled: boolean; onSelect: (value: Value) => void }) {
  const { width, fontScale } = useWindowDimensions();
  const longest = Math.max(...options.map((option) => option.label.length));
  const fits = options.length <= MAX_SEGMENTS && fontScale < 1.35 && longest * LETTER * Math.max(1, fontScale) <= (Math.min(width, 560) - SIDES) / options.length;
  if (!fits || options.length < 2) {
    return (
      <ListSection title={title}>
        {options.map((option, index) => <Row key={option.value} label={option.label} selected={option.value === selected} disabled={disabled} last={index === options.length - 1} onPress={() => onSelect(option.value)} />)}
      </ListSection>
    );
  }
  return (
    <View className="gap-2" accessibilityLabel={title} style={disabled ? { opacity: 0.5 } : undefined}>
      <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">{title}</Text>
      <SegmentedControl role="button" disabled={disabled} options={options.map((option) => ({ ...option, accessibilityLabel: `${title}: ${option.label}` }))} selected={selected ?? "" as Value} onSelect={onSelect} />
    </View>
  );
}
