"use client";

import "../onboarding/onboarding.css";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { hasUserMd } from "@/convex/lib/pages";
import { errorText } from "@/lib/format";
import { EMPTY_ANSWERS, PERSONALITIES, composeUserMd } from "@/lib/persona";
import { useSession } from "@/lib/session";
import { Spinner } from "@/components/ui/spinner";
import { BrainStep } from "../onboarding/brain-step";
import { ConnectStep } from "../onboarding/connect-step";
import { DoneStep } from "../onboarding/done-step";
import { HelloStep } from "../onboarding/hello-step";
import { inDesktopApp, Tick } from "../onboarding/kit";
import { PhoneStep } from "../onboarding/phone-step";
import { ReviewStep } from "../onboarding/review-step";
import { Backdrops, Confetti, Stage, type Backdrop, type Pose } from "../onboarding/stage";
import type { Draft } from "../onboarding/types";
import { YouStep } from "../onboarding/you-step";

type Step = "brain" | "you" | "review" | "connect" | "phone" | "hello" | "done";

/** Each step's Perry and backdrop: the clay pose that fits what is being asked, over a sunlit scene. */
const LOOK: Record<Step, { pose: Pose; bg: Backdrop }> = {
  brain: { pose: "think", bg: "wash" },
  you: { pose: "wave", bg: "wash" },
  review: { pose: "wave", bg: "wash" },
  connect: { pose: "messages", bg: "meadow" },
  phone: { pose: "phone", bg: "sky" },
  hello: { pose: "listen", bg: "dusk" },
  done: { pose: "cheer", bg: "wash" },
};

/**
 * The phases the indicator names, never a count of screens. Set up is the computer's own, done by the time this page
 * opens; Make it yours is optional and holds three steps.
 */
const PHASES: Array<{ name: string; steps: Step[]; optional?: boolean; settled?: boolean }> = [
  { name: "Set up", steps: [], settled: true },
  { name: "Brain", steps: ["brain"] },
  { name: "Make it yours", steps: ["you", "review", "connect", "phone"], optional: true },
  { name: "Say hello", steps: ["hello"] },
];

/** Where the welcome page is, kept for this tab so a sign-in that leaves the page (and comes back) does not start over. */
const KEEP = "perry:welcome";
type Kept = { at: Step; draft: Draft };

/**
 * Getting to know each other, before the first chat, as one card on Perry's stage: his brain, who you are, where to
 * reach him, your phone, and saying hello. Everything after the brain is optional and skippable, and each step
 * does the real thing (the same actions as Settings). A returning owner, who already has a USER.md, also gets a
 * review of it, since saving here replaces that page. In a plain browser there is no desktop pet, so Say hello shows
 * only when the pet can run.
 */
export function Welcome() {
  const { dashboardKey } = useSession();
  const router = useRouter();
  const reduce = useReducedMotion();
  const persona = useQuery(api.dashboard.getPersona, { key: dashboardKey });
  const status = useQuery(api.dashboard.getStatus, { key: dashboardKey });
  const pet = useQuery(api.pet.status, { key: dashboardKey });
  const complete = useMutation(api.dashboard.completeOnboarding);
  const skip = useMutation(api.dashboard.skipOnboarding);
  const markApp = useMutation(api.dashboard.updateGetStarted);

  const [at, setAt] = useState<Step>("brain");
  const [dir, setDir] = useState(1);
  const [draft, setDraft] = useState<Draft>({ call: "", preset: PERSONALITIES[0].id, help: [], answered: false });
  const [userMd, setUserMd] = useState("");
  const [edited, setEdited] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [speech, setSpeech] = useState({ text: "", on: false });
  const [hidden, setHidden] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const bubble = useRef<number>(undefined);
  const timezone = typeof Intl === "undefined" ? "" : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const returning = persona ? hasUserMd(persona.user) : false;
  const desktop = typeof document !== "undefined" && inDesktopApp();
  // Saying hello needs the pet: in the desktop app it can be turned on, in a browser only a pet already here counts.
  const canHello = desktop || Boolean(pet?.running) || Boolean(pet?.setup);

  const order = useMemo<Step[]>(() => ["brain", "you", ...(returning ? ["review" as const] : []), "connect", "phone", ...(canHello ? ["hello" as const] : []), "done"], [returning, canHello]);

  // Start from what is saved, or from where this tab was.
  useEffect(() => {
    if (loaded || !persona || !status || !pet) return;
    const known = PERSONALITIES.find((item) => item.text === persona.personality);
    let start: Kept = { at: "brain", draft: { call: status.displayName ?? "", preset: known?.id ?? (persona.personality ? null : PERSONALITIES[0].id), help: [], answered: false } };
    try {
      const kept = JSON.parse(window.sessionStorage.getItem(KEEP) ?? "null") as Kept | null;
      if (kept && kept.at && kept.draft) start = kept;
    } catch { /* No kept place: the page starts at its beginning. */ }
    setDraft(start.draft);
    setAt(start.at === "done" ? "brain" : start.at);
    setLoaded(true);
  }, [loaded, persona, status, pet]);
  useEffect(() => {
    if (!loaded) return;
    try { window.sessionStorage.setItem(KEEP, JSON.stringify({ at, draft } satisfies Kept)); } catch { /* Storage is a convenience here. */ }
  }, [loaded, at, draft]);

  // Loops sleep while the tab is hidden.
  useEffect(() => {
    const onVisibility = () => setHidden(document.visibilityState === "hidden");
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // Perry's speech bubble: what he says reacts to what is done, after a beat when the step has just arrived.
  const say = useCallback((text: string, delay = 0) => {
    window.clearTimeout(bubble.current);
    const show = () => setSpeech({ text, on: true });
    if (delay) bubble.current = window.setTimeout(show, delay); else show();
  }, []);
  const hush = useCallback(() => { window.clearTimeout(bubble.current); setSpeech((current) => ({ ...current, on: false })); }, []);
  useEffect(() => () => window.clearTimeout(bubble.current), []);

  const go = useCallback((step: Step, direction: number) => {
    hush();
    setDir(direction);
    setError("");
    setAt(step);
  }, [hush]);
  const move = (by: number) => {
    const to = order[Math.max(0, Math.min(order.length - 1, order.indexOf(at) + by))];
    // Going on from "you" to the review of an existing USER.md, it starts from the answers unless it was edited.
    if (at === "you" && to === "review" && !edited) setUserMd(composeUserMd({ ...EMPTY_ANSWERS, call: draft.call, help: draft.help }, timezone));
    go(to, by);
  };
  useEffect(() => { if (loaded) heading.current?.focus({ preventScroll: true }); }, [at, loaded]);

  const later = () => {
    void skip({ key: dashboardKey }).then(() => { try { window.sessionStorage.removeItem(KEEP); } catch { /* Nothing kept. */ } router.replace("/chat"); }, (cause) => setError(errorText(cause)));
  };
  const open = async () => {
    if (opening) return;
    setOpening(true);
    setError("");
    try {
      const preset = PERSONALITIES.find((item) => item.id === draft.preset);
      const written = returning ? userMd : draft.call.trim() || draft.help.length ? composeUserMd({ ...EMPTY_ANSWERS, call: draft.call, help: draft.help }, timezone) : "";
      await complete({ key: dashboardKey, ...(draft.answered ? { ...(preset ? { personality: preset.text } : {}), ...(written.trim() ? { userMd: written } : {}) } : {}) });
      try { window.sessionStorage.removeItem(KEEP); } catch { /* Nothing kept. */ }
      router.replace("/chat?first=1");
    } catch (cause) {
      setError(errorText(cause));
      setOpening(false);
    }
  };

  if (!loaded || !persona || !status || !pet) {
    return <main className="grid min-h-dvh place-items-center"><Spinner className="size-5 text-muted-foreground" /></main>;
  }

  const step: Step = order.includes(at) ? at : "brain";
  const look = LOOK[step];
  const index = order.indexOf(step);
  const shared = { say, heading, next: () => move(1), back: () => move(-1) };
  const phases = PHASES.filter((phase) => phase.name !== "Say hello" || canHello).map((phase) => {
    const steps = phase.steps.filter((step) => order.includes(step));
    const finished = steps.filter((step) => order.indexOf(step) < index).length;
    const here = steps.includes(step);
    const done = phase.settled || (finished === steps.length && !here);
    return { ...phase, done, here, fraction: done ? 1 : (finished + (here ? 0.5 : 0)) / (steps.length || 1) };
  });
  const assistant = persona.name;

  return (
    <main className="onb" data-hidden={hidden || undefined} data-step={step}>
      <Backdrops name={look.bg} />
      <div className="scene">
        <Stage pose={look.pose} say={speech.text} on={speech.on}>{step === "done" && <Confetti />}</Stage>
        <section className="card glass" aria-label={`Getting to know ${assistant}`}>
          <ol className="stp" aria-label="Progress">
            {phases.map((phase) => (
              <li key={phase.name} className={`seg ${phase.done ? "done" : phase.here ? "now" : ""}`} aria-current={phase.here ? "step" : undefined}>
                <div className="bar"><i style={{ transform: `scaleX(${phase.fraction})` }} /></div>
                <div className="lab">{phase.done && <Tick size={10} />}{phase.name}{phase.done && <span className="sr-only"> (done)</span>}</div>
                {phase.optional && <div className="optl">Optional</div>}
              </li>
            ))}
          </ol>
          <div className="slot">
            <AnimatePresence initial={false} custom={dir}>
              <motion.div key={step} custom={dir} className="content" style={{ "--x": `${18 * dir}px` } as React.CSSProperties}
                variants={{ exit: (direction: number) => reduce ? { opacity: 0 } : { opacity: 0, x: -14 * direction, filter: "blur(3px)" } }} exit="exit"
                transition={{ duration: 0.18, ease: "easeOut" }}>
                {step === "brain" && <BrainStep {...shared} later={later} />}
                {step === "you" && <YouStep {...shared} draft={draft} change={setDraft} review={returning} />}
                {step === "review" && <ReviewStep {...shared} text={userMd} edited={edited} onChange={(text) => { setUserMd(text); setEdited(true); }} onRebuild={() => { setUserMd(composeUserMd({ ...EMPTY_ANSWERS, call: draft.call, help: draft.help }, timezone)); setEdited(false); }} />}
                {step === "connect" && <ConnectStep {...shared} onApp={() => void markApp({ key: dashboardKey, appConnected: true }).catch(() => {})} />}
                {step === "phone" && <PhoneStep {...shared} />}
                {step === "hello" && <HelloStep {...shared} name={draft.call.trim()} />}
                {step === "done" && <DoneStep {...shared} name={draft.call.trim()} personalized={draft.answered} opening={opening} onOpen={() => void open()} error={error} />}
              </motion.div>
            </AnimatePresence>
          </div>
        </section>
      </div>
    </main>
  );
}
