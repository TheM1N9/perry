/**
 * Pause Perry from the Board's header, as the desktop's Board pauses from its own (components/dashboard/pause.tsx,
 * BoardPause): one button that opens an action sheet to pause or resume, with what that does in a line. While Perry
 * is paused the header's title says so, after 0.8 s so a quick round trip doesn't flash it, and the button reads
 * Resume. Settings' Pause row opens the same sheet (`open`), on the same switch (convex/pause.ts).
 */
import { useState, type ReactNode } from "react";
import { Pressable } from "react-native";
import { useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { PauseView } from "@/convex/pause";
import { errorText } from "@/lib/format";
import { SymbolView } from "~/t3/components/ui/AppSymbol";
import { AppText as Text } from "~/t3/components/ui/AppText";
import { haptic } from "~/ui/haptic";
import { useAsk } from "./ask";
import { useSteady } from "./motion";

/** The title waits this long before it says Perry is paused, and says it at least as long. */
const TITLE_AFTER_MS = 800;

export type PauseControl = {
  button: ReactNode; sheet: ReactNode;
  /** Whether the title should say Perry is paused (steadied). */
  paused: boolean;
  /** For a control of another look (Settings' row): the sheet, whether Perry is paused now, can't be changed now, or is changing. */
  open: () => void; isPaused: boolean; off: boolean; busy: boolean;
};

/**
 * The header's button, the sheet it opens, and whether the title should say Perry is paused. `view` undefined: not
 * known yet. A switch that fails is said through `onError`.
 */
export function usePauseControl({ serverKey, view, disabled, onError }: { serverKey: string; view: PauseView | undefined; disabled: boolean; onError: (text: string) => void }): PauseControl {
  const set = useMutation(api.pause.set);
  const [ask, sheet] = useAsk();
  // What was asked for while it is on its way: the button says "Pausing…" or "Resuming…" until it lands.
  const [saving, setSaving] = useState<boolean | null>(null);
  const isPaused = Boolean(view?.paused);
  const paused = useSteady(isPaused, TITLE_AFTER_MS);
  const change = (next: boolean) => {
    setSaving(next);
    set({ key: serverKey, paused: next }).catch((cause: unknown) => onError(`Couldn't ${next ? "pause" : "resume"} Perry: ${errorText(cause)}`)).finally(() => setSaving(null));
  };
  const open = () => ask(isPaused
    ? { title: "Resume Perry?", message: "Replies, tasks and schedules start again. Schedules missed while paused wait for you to run or skip them.", choice: { label: "Resume Perry" }, onChoose: () => change(false) }
    : { title: "Pause Perry?", message: "Stops current replies and tasks, and nothing new starts until you resume. Finished work isn't undone.", choice: { label: "Pause Perry", destructive: true }, onChoose: () => { haptic.warning(); change(true); } });
  const off = disabled || !view || saving !== null;
  const word = saving === true ? "Pausing…" : saving === false ? "Resuming…" : isPaused ? "Resume" : "Pause";
  const button = (
    <Pressable testID="board-pause" accessibilityRole="button" accessibilityLabel={word} accessibilityState={{ disabled: off, busy: saving !== null }} disabled={off} onPress={open}
      hitSlop={8} className={`min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-1.5 px-2 active:opacity-60 ${off && saving === null ? "opacity-40" : ""}`}>
      {/* A round bar button, as T3's header buttons are: the foreground's colour, not the brand's. */}
      <SymbolView name={isPaused ? "play" : "pause"} size={16} tintColorClassName="accent-icon" type="monochrome" weight="semibold" />
      <Text className="font-t3-semibold text-base text-foreground">{word}</Text>
    </Pressable>
  );
  return { button, sheet, paused, open, isPaused, off, busy: saving !== null };
}
