"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAction, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { holdProblem, keysOf } from "@/convex/lib/shortcuts";
import { errorText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { Foot, Lead, R, Spin } from "./kit";
import type { StepProps } from "./types";

/** What a pressed key says it is, in the words of the keycaps (⌥ on a Mac, Alt elsewhere). */
const NAMES: Record<string, string[]> = { Alt: ["⌥", "Alt"], Control: ["⌃", "Ctrl"], Meta: ["⌘", "Super", "Win", "Meta"], Shift: ["⇧", "Shift"], " ": ["Space"] };
const BARS = 13;

/**
 * Say hello: the Talk shortcut as keycaps that sink when pressed, bars that follow a voice while they are held, and a
 * "Nice!" stamp once Perry has really heard it (pet.heardVoice). The way on appears only then; Skip sits beside it.
 */
export function HelloStep({ say, next, back, heading, name }: StepProps & { name: string }) {
  const { dashboardKey } = useSession();
  const pet = useQuery(api.pet.status, { key: dashboardKey });
  const shortcuts = useQuery(api.dashboard.getShortcuts, { key: dashboardKey });
  const turnOn = useAction(api.pet.turnOn);
  const [down, setDown] = useState<Set<number>>(new Set());
  const [short, setShort] = useState(false);
  const bars = useRef<HTMLDivElement>(null);
  const startedAt = useRef(0);
  const heard = Boolean(pet?.heardVoice);
  const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
  const keys = shortcuts ? keysOf(shortcuts.shortcuts.talk, mac) : [];
  const onlyTap = holdProblem(shortcuts?.pet.keys.talk?.hold) !== null;
  const held = down.size > 0;

  useEffect(() => { say("I'm all ears.", 650); }, [say]);
  // Heard for real: Perry answers, once.
  const answered = useRef(false);
  useEffect(() => { if (heard && !answered.current) { answered.current = true; say(`Hi ${name || "there"}! Loud and clear.`); } }, [heard, name, say]);

  // The bars move while a key is held, and stop with it, or with the step.
  useEffect(() => {
    if (!held) return;
    startedAt.current = performance.now();
    const root = bars.current;
    let frame = 0;
    const level = () => {
      const t = performance.now() / 1000;
      root?.querySelectorAll<HTMLElement>("i").forEach((bar, index) => { bar.style.transform = `scaleY(${1 + Math.abs(Math.sin(t * 7 + index * 0.7) * Math.sin(t * 3.1 + index)) * 4.6})`; });
      frame = requestAnimationFrame(level);
    };
    frame = requestAnimationFrame(level);
    return () => {
      cancelAnimationFrame(frame);
      root?.querySelectorAll<HTMLElement>("i").forEach((bar) => { bar.style.transform = ""; });
      setShort(performance.now() - startedAt.current < 350);
    };
  }, [held]);

  // The real keys sink the caps too, while this window has focus; the pet hears them in any app.
  useEffect(() => {
    if (!keys.length) return;
    const set = (event: KeyboardEvent, on: boolean) => {
      const labels = NAMES[event.key] ?? [event.key.length === 1 ? event.key.toUpperCase() : event.key];
      const index = keys.findIndex((label) => labels.includes(label));
      if (index < 0) return;
      setDown((current) => { const next = new Set(current); if (on) next.add(index); else next.delete(index); return next; });
    };
    const press = (event: KeyboardEvent) => set(event, true);
    const lift = (event: KeyboardEvent) => set(event, false);
    const blur = () => setDown(new Set());
    window.addEventListener("keydown", press);
    window.addEventListener("keyup", lift);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("keydown", press); window.removeEventListener("keyup", lift); window.removeEventListener("blur", blur); };
  }, [keys.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  // A pointer pressed on a cap lets go anywhere.
  const grab = (event: React.PointerEvent) => {
    event.preventDefault();
    setDown(new Set(keys.map((_, index) => index)));
    const up = () => { setDown(new Set()); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const working = pet?.setup?.state === "working";
  const failed = pet?.setup?.state === "failed" ? pet.setup : null;
  return (
    <>
      <Lead ref={heading} sub="Talk to Perry from any app, with no window to open.">Say <i>hello</i></Lead>
      <R d={130} y={14} style={{ position: "relative", marginTop: 26, textAlign: "center" }}>
        <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 12, flexWrap: "wrap", minHeight: 62 }}>
          {keys.map((label, index) => (
            <span key={index} style={{ display: "contents" }}>
              {index > 0 && <span aria-hidden style={{ color: "var(--ink-3)", fontSize: 20 }}>+</span>}
              <kbd className={`key${down.has(index) ? " down" : ""}`} style={label === "Space" ? { minWidth: 200 } : undefined} onPointerDown={grab}>{label}</kbd>
            </span>
          ))}
        </div>
        <p style={{ marginTop: 20, fontSize: 16 }} aria-live="polite">
          {heard ? <>Perry heard you. That&apos;s all it takes.</>
            : held ? <span style={{ color: "var(--teal-ink)", fontWeight: 600 }}>Listening…</span>
            : short ? <>Hold a little longer, then say <b>&ldquo;Hi Perry&rdquo;</b>.</>
            : onlyTap ? <>Tap them, say <b>&ldquo;Hi Perry&rdquo;</b>, and tap them again.</>
            : <>Hold them, say <b>&ldquo;Hi Perry&rdquo;</b>, let go.</>}
        </p>
        <div ref={bars} className="bars" style={{ marginTop: 14 }} aria-hidden>{Array.from({ length: BARS }, (_, index) => <i key={index} style={{ transformOrigin: "center", willChange: held ? "transform" : undefined }} />)}</div>
        {heard && <span className="stamp" style={{ right: 36, top: -14 }}>Nice!</span>}
        {!heard && pet && !pet.running && (
          <div style={{ marginTop: 16 }}>
            {working
              ? <p className="small row" style={{ justifyContent: "center", gap: 7 }}><Spin />{pet.setup?.step ?? "Getting him ready…"}</p>
              : <>
                <p className="small">{failed ? failed.error : `Perry's desktop pet is not running on ${pet.host}.`}</p>
                <button type="button" className="btn sm" style={{ marginTop: 8 }} onClick={() => void turnOn({ key: dashboardKey }).catch((cause) => toast.error(errorText(cause)))}>{failed ? "Try again" : "Put Perry on my desktop"}</button>
              </>}
          </div>
        )}
      </R>
      <div className="gap" />
      <Foot>
        <button type="button" className="btn link" onClick={back}>Back</button>
        <span className="grow" />
        {!heard && <button type="button" className="btn link" onClick={next}>Skip, I&apos;ll try later</button>}
        {heard && <button type="button" className="btn pri pop" onClick={next}>Continue</button>}
      </Foot>
    </>
  );
}
