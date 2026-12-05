/**
 * Pause Perry from the Board's header, as the desktop's Board pauses from its own (components/dashboard/pause.tsx,
 * BoardPause): one button that opens an action sheet to pause or resume, with what that does in a line, and the
 * Board saying "Perry is paused" while it is. Settings' Pause row opens the same sheet (`open`), on the same switch
 * (convex/pause.ts).
 */
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { PauseView } from "@/convex/pause";
import { errorText } from "@/lib/format";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { useAsk } from "./ask";
import { useSteady } from "./motion";

export type PauseControl = {
  button: ReactNode; sheet: ReactNode; status: ReactNode;
  /** For a control of another look (Settings' row): the sheet, whether Perry is paused, can't be changed now, is changing, or failed to. */
  open: () => void; paused: boolean; off: boolean; busy: boolean; error: string;
};

/** The header's button, and the sheet and words it brings. `view` undefined: not known yet. */
export function usePauseControl({ serverKey, view, disabled }: { serverKey: string; view: PauseView | undefined; disabled: boolean }): PauseControl {
  const set = useMutation(api.pause.set);
  const [ask, sheet] = useAsk();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const busy = useSteady(saving);
  const paused = Boolean(view?.paused);
  const change = (next: boolean) => {
    setSaving(true);
    setError("");
    set({ key: serverKey, paused: next }).catch((cause: unknown) => setError(errorText(cause))).finally(() => setSaving(false));
  };
  const open = () => ask(paused
    ? { title: "Resume Perry?", message: "Replies, tasks and schedules start again. Schedules missed while paused wait for you to run or skip them.", choice: { label: "Resume Perry" }, onChoose: () => change(false) }
    : { title: "Pause Perry?", message: "Stops current replies and tasks, and nothing new starts until you resume. Finished work isn't undone.", choice: { label: "Pause Perry", destructive: true }, onChoose: () => change(true) });
  const off = disabled || !view || saving;
  const button = (
    <Pressable testID="board-pause" accessibilityRole="button" accessibilityLabel={paused ? "Resume" : "Pause"} accessibilityState={{ disabled: off }} disabled={off} onPress={open}
      hitSlop={8} className={`min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-1.5 active:opacity-60 ${off ? "opacity-40" : ""}`}>
      <SymbolView name={paused ? "play" : "pause"} size={15} tintColorClassName="accent-primary-text" type="monochrome" />
      <Text className="font-t3-medium text-base text-primary-text">{paused ? "Resume" : "Pause"}</Text>
    </Pressable>
  );
  const status = paused || busy || error ? (
    <View accessibilityLiveRegion="polite" className="gap-0.5 rounded-2xl bg-subtle px-4 py-3">
      {paused ? <Text testID="board-paused" className="font-t3-medium text-base text-warning-foreground">Perry is paused</Text> : null}
      {paused ? <Text className="text-sm text-foreground-muted">Nothing runs until you resume.</Text> : null}
      {busy ? <Text className="text-sm text-foreground-muted">{paused ? "Resuming…" : "Pausing…"}</Text> : null}
      {error ? <Text accessibilityRole="alert" className="text-sm text-danger-foreground">{`Couldn't change it: ${error}`}</Text> : null}
    </View>
  ) : null;
  return { button, sheet, status, open, paused, off, busy, error };
}
