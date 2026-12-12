/**
 * The pairing behind the onboarding screens (app/pair/*). However a pairing begins (a scan that was confirmed, a typed code
 * that was confirmed, a link opened, Pair chosen for another Perry in the paired app), it ends in the same pair().
 *
 * One pairing at a time: two redeems from this install would revoke each other's key on the server, and the slower
 * answer could leave the phone holding the revoked one. A link that arrives meanwhile waits, the newest one only, and is
 * tried if the running one fails.
 */
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { dueForPrimer, handingOff, setHolding, setSwitching } from "~/perry/pair-link";
import { type PairPayload } from "~/perry/pairing";
import { PairError, usePerry } from "~/perry/provider";
import { haptic } from "~/ui/haptic";

export const HEADINGS = { offline: "Can't connect", restarting: "Perry is restarting", unauthorized: "Wrong Perry", outdated: "Update needed", code: "That code didn't work" } as const;

/** `confirm`: the Connect button, which shows its own spinner and tick. `link`: a link or a scan taken without asking. `switch`: Pair chosen for another Perry in the paired app. */
export type Via = "confirm" | "link" | "switch";
/** How long the Connect button's tick shows before the app opens. */
const TICK_MS = 650;

type Flow = {
  busy: boolean;
  via: Via;
  /** The button after Connect was pressed. */
  phase: "idle" | "busy" | "done";
  problem: PairError | null;
  clearProblem: () => void;
  /** The Perry the owner is about to confirm: scanned or typed, not yet paired. */
  candidate: PairPayload | null;
  setCandidate: (payload: PairPayload | null) => void;
  start: (first: PairPayload | Error, how?: Via) => Promise<void>;
  /** Try the last pairing again (after "Update needed"). */
  again: () => void;
  /** An Error to show without pairing (a QR code that is not Perry's). */
  fail: (message: string) => void;
};

const Context = createContext<Flow | null>(null);

export function usePairing(): Flow {
  const flow = use(Context);
  if (!flow) throw new Error("Wrap the screen in <PairingFlow>.");
  return flow;
}

export function PairingFlow({ children }: { children: ReactNode }) {
  const { pair } = usePerry();
  // Pair chosen for another Perry in the paired app: busy from the first frame, so a form never shows first.
  const [busy, setBusy] = useState(handingOff);
  const [via, setVia] = useState<Via>(() => handingOff() ? "switch" : "link");
  const [phase, setPhase] = useState<Flow["phase"]>("idle");
  const [problem, setProblem] = useState<PairError | null>(null);
  const [candidate, setCandidate] = useState<PairPayload | null>(null);
  const last = useRef<{ payload: PairPayload; how: Via } | null>(null);
  const running = useRef(false);
  const waiting = useRef<PairPayload | Error | null>(null);
  const tick = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const gone = useRef(false);

  // Gone with the screens: the tick's wait ends, and the screens are no longer held up.
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      clearTimeout(tick.current);
      setHolding(false);
    };
  }, []);

  const start = useCallback(async (first: PairPayload | Error, how: Via = "link") => {
    if (running.current) {
      waiting.current = first;
      return;
    }
    running.current = true;
    const next = () => { const payload = waiting.current; waiting.current = null; return payload; };
    // A bad link that waited behind a failed pairing doesn't hide why that pairing failed.
    let failed = false;
    try {
      for (let payload: PairPayload | Error | null = first; payload; payload = next()) {
        if (payload instanceof Error) {
          if (!failed) setProblem(new PairError(payload.message, "code"));
          continue;
        }
        const began = payload === first ? how : "link";
        last.current = { payload, how: began };
        setVia(began);
        // A switch to another Perry is covered by one "Pairing…" until its tabs are up (src/perry/pair-link.ts).
        if (began === "switch") setSwitching(true);
        setBusy(true);
        setPhase("busy");
        setProblem(null);
        // The tick is shown by keeping these screens up a moment after the pairing worked.
        if (began === "confirm") setHolding(true);
        try {
          await pair(payload);
          haptic.success();
          waiting.current = null;
          dueForPrimer(true);
          if (began === "confirm" && !gone.current) {
            setPhase("done");
            await new Promise<void>((resolve) => { tick.current = setTimeout(resolve, TICK_MS); });
          }
          return;
        } catch (error) {
          haptic.error();
          setProblem(error instanceof PairError ? error : new PairError(error instanceof Error ? error.message : String(error), "offline"));
          setBusy(false);
          setPhase("idle");
          setSwitching(false);
          failed = true;
        } finally {
          setHolding(false);
        }
      }
    } finally {
      running.current = false;
    }
  }, [pair]);

  const again = useCallback(() => {
    if (last.current) void start(last.current.payload, last.current.how);
    else setProblem(null);
  }, [start]);
  const clearProblem = useCallback(() => setProblem(null), []);
  const fail = useCallback((message: string) => setProblem(new PairError(message, "code")), []);

  const value = useMemo(() => ({ busy, via, phase, problem, clearProblem, candidate, setCandidate, start, again, fail }),
    [busy, via, phase, problem, clearProblem, candidate, start, again, fail]);
  return <Context value={value}>{children}</Context>;
}
