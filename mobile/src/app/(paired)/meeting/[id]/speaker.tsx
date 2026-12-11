/**
 * Who a voice in a meeting is, from the transcript's "Who spoke" row (the dashboard's menu, components/dashboard/
 * screens/meetings.tsx Speakers): a name Perry suggested (confirm, or "Not them"), one of the meeting's attendees, "That's
 * me", or a name typed. Every line of theirs then shows it. The notes are only rewritten when asked.
 *
 * Perry is asked for this voice's details (who else was there, its first words) only now that the sheet is open, as
 * one request that is cancelled if the sheet goes; the transcript itself reads no more than it did.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { functionName } from "@/client/backend";
import { useConvex, useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { SpeakersView, SpeakerView } from "@/convex/meetings";
import { errorText } from "@/lib/format";
import { usePerry } from "~/perry/provider";
import { skewMessage, UPDATE_PERRY } from "~/perry/skew";
import { SymbolView, type AppSymbolName } from "~/t3/components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "~/t3/components/ui/AppText";
import { Button } from "~/t3/components/ui/Button";
import { ListSection } from "~/t3/components/ui/ListSection";
import { RowPressable } from "~/t3/components/ui/RowPressable";
import { haptic } from "~/ui/haptic";
import { Sheet } from "~/ui/sheet";

export { ScreenError as ErrorBoundary } from "~/ui";

const SPEAKERS = functionName(api.meetings.speakers);

export default function Speaker() {
  const { id: param = "", speaker: speakerId = "" } = useLocalSearchParams<{ id: string; speaker: string }>();
  const id = param as Id<"meetings">;
  const client = useConvex();
  const { key } = usePerry().session!.server;
  const [view, setView] = useState<SpeakersView | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [typing, setTyping] = useState<string | null>(null);
  /** Something was changed: the notes can be written again with the names. */
  const [changed, setChanged] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const name = useMutation(api.meetings.nameSpeaker);
  const mine = useMutation(api.meetings.claimSpeaker);
  const notThem = useMutation(api.meetings.notThem);
  const dismiss = useMutation(api.meetings.dismissSuggestion);
  const regenerate = useMutation(api.meetings.regenerate);

  const load = useCallback((signal: AbortSignal) => {
    client.call<SpeakersView>(SPEAKERS, { key, id }, { signal }).then((answer) => { if (!signal.aborted) setView(answer.value); }, (error) => {
      if (!signal.aborted) setProblem(skewMessage(error, errorText, UPDATE_PERRY));
    });
  }, [client, key, id]);
  const reload = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const stop = new AbortController();
    reload.current = stop;
    load(stop.signal);
    // Whichever request is on its way (the first, or the one after a change) goes with the sheet.
    return () => reload.current?.abort();
  }, [load]);

  const speaker: SpeakerView | undefined = view?.speakers.find((each) => each.id === speakerId);
  /** One change at a time; the sheet then shows how the voice stands now. */
  const change = async (act: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setProblem("");
    try {
      await act();
      haptic.success();
      if (!mounted.current) return true;
      setChanged(true);
      setTyping(null);
      reload.current?.abort();
      reload.current = new AbortController();
      load(reload.current.signal);
      return true;
    } catch (error) {
      haptic.error();
      if (mounted.current) setProblem(skewMessage(error, errorText, UPDATE_PERRY));
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const rename = (to: string) => change(() => name({ key, id, speaker: speakerId, name: to }));
  const others = speaker && view ? [...new Set(view.attendees.map((each) => each.trim()).filter((each) => each && each !== speaker.label))] : [];

  return (
    <Sheet title={speaker ? `Who is ${speaker.label}?` : "Who spoke"} testID="meeting-speaker">
      {speaker ? <Text numberOfLines={3} className="px-1 text-sm text-foreground-muted">“{speaker.sample}”</Text> : view ? <Text className="px-1 text-sm text-foreground-muted">This voice is no longer in the transcript.</Text> : problem ? null : <Text accessibilityLiveRegion="polite" className="px-1 text-sm text-foreground-muted">Loading…</Text>}
      {speaker?.suggested ? (
        <ListSection>
          <Row icon="checkmark" label={`It’s ${speaker.suggested}`} disabled={busy} onPress={() => void rename(speaker.suggested!)} />
          <Row icon="xmark" label={`Not ${speaker.suggested}`} disabled={busy} onPress={() => void change(() => dismiss({ key, id, speaker: speakerId }))} />
        </ListSection>
      ) : null}
      {speaker?.recognised ? (
        <ListSection>
          <Row icon="xmark" label={`Not ${speaker.label}`} hint="Perry thought it knew this voice" disabled={busy} onPress={() => void change(() => notThem({ key, id, speaker: speakerId }))} />
        </ListSection>
      ) : null}
      {speaker && (others.length || speaker.source !== "you") ? (
        <ListSection>
          {others.map((each) => <Row key={each} icon="person.2" label={each} disabled={busy} onPress={() => void rename(each)} />)}
          {speaker.source !== "you" ? <Row icon="person.2" label="That’s me" disabled={busy} onPress={() => void change(() => mine({ key, id, speaker: speakerId }))} /> : null}
        </ListSection>
      ) : null}
      {speaker ? (typing === null ? (
        <ListSection>
          <Row icon="pencil" label="Type a name…" disabled={busy} onPress={() => setTyping(speaker.named ? speaker.label : "")} />
          {speaker.named && !speaker.calendar && speaker.source !== "you" ? <Row icon="xmark" label="Clear name" disabled={busy} onPress={() => void rename("")} /> : null}
        </ListSection>
      ) : (
        <View className="gap-3">
          <ListSection>
            <AppTextInput testID="speaker-name" className="min-h-[48px] rounded-none border-0 bg-transparent px-[14px]" accessibilityLabel="Name" value={typing} maxLength={60} autoFocus selectTextOnFocus editable={!busy}
              returnKeyType="done" onChangeText={setTyping} onSubmitEditing={() => { if (typing.trim()) void rename(typing); }} />
          </ListSection>
          <Text className="px-1 text-sm text-foreground-muted">Every line of theirs shows this name. Perry remembers their voice on this computer only, if “Remember voices” is on in Settings.</Text>
          <Button label="Save" tone="primary" fullWidth loading={busy} disabled={!typing.trim()} onPress={() => void rename(typing)} />
        </View>
      )) : null}
      {problem ? <Text accessibilityRole="alert" className="px-1 text-sm text-danger-foreground">{problem}</Text> : null}
      {changed && view?.written ? (
        <Button label="Rewrite notes with names" tone="outline" fullWidth disabled={busy}
          onPress={() => void change(() => regenerate({ key, id })).then((ok) => { if (ok && mounted.current) router.back(); })} />
      ) : null}
    </Sheet>
  );
}

function Row({ icon, label, hint, disabled, onPress }: { icon: AppSymbolName; label: string; hint?: string; disabled?: boolean; onPress: () => void }) {
  return (
    <RowPressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled: Boolean(disabled) }} disabled={disabled} onPress={onPress} className="bg-grouped-card">
      <View className="min-h-[48px] flex-row items-center gap-3 px-[14px] py-[7px]">
        <SymbolView name={icon} size={18} tintColorClassName="accent-icon-muted" type="monochrome" />
        <Text className="min-w-0 flex-1 text-base text-foreground">{label}</Text>
      </View>
    </RowPressable>
  );
}
