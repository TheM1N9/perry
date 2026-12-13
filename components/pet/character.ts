import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useMutation, useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { errorText } from "@/lib/format";
import type { PerryOutfit } from "@/components/dashboard/perry-image";
import type { Board } from "@/convex/todos";
import type { PetMeetings } from "@/convex/meetings";
import { dayOf } from "@/convex/lib/jobUsage";

/** How talking works on this computer: the microphone, the sounds, whether what is said goes at once. */
const VOICE_STORAGE = "perry.pet.voice";
export type LocalVoice = { microphone?: string; sounds: boolean; sendsAtOnce: boolean };
const DEFAULT_VOICE: LocalVoice = { sounds: true, sendsAtOnce: true };

/** Keep the device id local. On the home computer the two switches also live in Settings. */
export function useCharacter(key: string, paired: boolean, preferences: Pick<Storage, "getItem" | "setItem">) {
  const character = useOptionalQuery(api.pet.character, { key }, { missingOk: true }).value;
  const saveCharacter = useMutation(api.pet.setCharacter);
  const [storedVoice, setLocalVoice] = useState<LocalVoice>(() => {
    try { return { ...DEFAULT_VOICE, ...JSON.parse(preferences.getItem(VOICE_STORAGE) ?? "{}") as Partial<LocalVoice> }; }
    catch { return DEFAULT_VOICE; }
  });
  const localVoice = useMemo(() => paired ? storedVoice : {
    ...storedVoice, sounds: character?.sounds ?? storedVoice.sounds, sendsAtOnce: character?.sendsAtOnce ?? storedVoice.sendsAtOnce,
  }, [paired, storedVoice, character?.sounds, character?.sendsAtOnce]);
  const localVoiceNow = useRef(localVoice);
  useLayoutEffect(() => { localVoiceNow.current = localVoice; }, [localVoice]);
  useEffect(() => {
    if (!paired && character) {
      // Keep dashboard opt-outs in the local fallback for the next launch, before the first query returns.
      if (storedVoice.sounds !== localVoice.sounds || storedVoice.sendsAtOnce !== localVoice.sendsAtOnce) {
        setLocalVoice(localVoice);
        preferences.setItem(VOICE_STORAGE, JSON.stringify(localVoice));
      }
      for (const setting of ["sounds", "sendsAtOnce"] as const) {
        if (character[setting] === undefined && storedVoice[setting] === false) {
          void saveCharacter({ key, setting, enabled: false, ifUnset: true }).catch((cause) => toast.error(errorText(cause)));
        }
      }
    }
  }, [key, paired, character, storedVoice, localVoice, preferences, saveCharacter]);
  const changeVoice = useCallback((change: Partial<LocalVoice>) => {
    if (!paired && character) {
      for (const setting of ["sounds", "sendsAtOnce"] as const) {
        const enabled = change[setting];
        if (enabled !== undefined) void saveCharacter({ key, setting, enabled }).catch((cause) => toast.error(errorText(cause)));
      }
    }
    if (!paired && character && !("microphone" in change)) return;
    const next = { ...localVoiceNow.current, ...change };
    setLocalVoice(next);
    preferences.setItem(VOICE_STORAGE, JSON.stringify(next));
  }, [preferences, paired, character, saveCharacter, key]);
  return { character, localVoice, localVoiceNow, changeVoice };
}

/** Motion's hook reads the initial preference. This window stays open when the OS setting changes. */
export function usePetReducedMotion() {
  const media = useMemo(() => window.matchMedia("(prefers-reduced-motion: reduce)"), []);
  const subscribe = useCallback((change: () => void) => {
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, [media]);
  return useSyncExternalStore(subscribe, () => media.matches);
}

/** The owner's calendar, including on paired computers. The pet's existing clock crosses midnight. */
export function outfitFor(now: number, timezone: string): PerryOutfit | undefined {
  const date = dayOf(now, timezone).slice(5);
  if (date === "12-31" || date === "01-01") return "star";
  if (date.startsWith("12-")) return "scarf";
}

export type Reaction = "cheer" | "tip";

/** Treat the first snapshot as history. Changes to a promise, reconnects and older notes resurfacing
 * after a deletion must never replay a write-up. Consume events even when the owner is off duty. */
export function useReaction(board: Board | undefined, written: PetMeetings["written"], ready: boolean, enabled: boolean) {
  const previous = useRef<Board["open"] | undefined>(undefined);
  const latest = useRef<number | undefined>(undefined);
  const [reaction, setReaction] = useState<{ pose: Reaction } | null>(null);
  useEffect(() => {
    // Removing the last item is not a completion. The board lists the newest completion first.
    const cleared = board?.open.length === 0 && previous.current?.some((todo) => todo.id === board.doneToday[0]?.id);
    if (board) previous.current = board.open;
    const at = written?.at ?? 0;
    const fresh = latest.current !== undefined && at > latest.current;
    if (ready) latest.current = Math.max(at, latest.current ?? 0);
    if (!enabled || document.hidden) return;
    if (cleared) setReaction({ pose: "cheer" });
    else if (fresh && written?.clear) setReaction({ pose: "tip" });
  }, [board, written, ready, enabled]);
  useEffect(() => {
    if (!reaction) return;
    if (!enabled) { setReaction(null); return; }
    // Allow the turn from a sleeping pose (510 ms) plus the full fist pump or salute.
    const timer = window.setTimeout(() => setReaction(null), reaction.pose === "cheer" ? 1750 : 1500);
    return () => window.clearTimeout(timer);
  }, [reaction, enabled]);
  return enabled ? reaction?.pose : undefined;
}
