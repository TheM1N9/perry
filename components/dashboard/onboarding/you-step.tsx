"use client";

import { useEffect, useRef } from "react";
import { HELP, PERSONALITIES } from "@/lib/persona";
import { Foot, Lead, R } from "./kit";
import type { Draft, StepProps } from "./types";

/** Perry's greeting in each personality, with the owner's name: the speech bubble previews it live. */
const VOICE: Record<string, (name: string) => string> = {
  warm: (name) => `Morning${name ? `, ${name}` : ""}! Two meetings today. Want me to take notes in the 11 o'clock?`,
  calm: (name) => `Morning${name ? `, ${name}` : ""}. Two meetings. I'll take notes at 11.`,
  playful: (name) => `Plot twist${name ? `, ${name}` : ""}: two meetings today. Shall I take notes at 11? 🎉`,
  formal: (name) => `Good morning${name ? `, ${name}` : ""}. You have two meetings today. Shall I take notes at 11?`,
};

/** Make it yours: what to call the owner, Perry's personality, and what they want help with, on one screen. */
export function YouStep({ say, next, back, heading, draft, change, review }: StepProps & { draft: Draft; change: (draft: Draft) => void; review: boolean }) {
  const timer = useRef<number>(undefined);
  const speak = (call: string, preset: string | null) => say((VOICE[preset ?? "warm"] ?? VOICE.warm)(call.trim()));
  useEffect(() => {
    speak(draft.call, draft.preset);
    // The bubble opens with the saved choices once, after the entrance; typing and chips speak for themselves after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => window.clearTimeout(timer.current);
  }, []);
  const type = (call: string) => {
    change({ ...draft, call });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => speak(call, draft.preset), 220);
  };
  return (
    <>
      <Lead ref={heading} sub="Change any of it later. He asks about the rest as you talk.">Make Perry <i>yours</i></Lead>
      <R d={130} y={10} style={{ marginTop: 20 }}>
        <label className="label" htmlFor="onb-call" style={{ display: "block" }}>What should Perry call you?</label>
        <input id="onb-call" className="field" value={draft.call} maxLength={24} autoComplete="given-name" onChange={(event) => type(event.target.value)} style={{ maxWidth: 260 }} />
      </R>
      <R d={170} y={10} style={{ marginTop: 16 }}>
        <p className="label" id="onb-voice">His personality</p>
        <div role="group" aria-labelledby="onb-voice" style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
          {PERSONALITIES.map((item) => (
            <button key={item.id} type="button" className="chip" aria-pressed={draft.preset === item.id} onClick={() => { change({ ...draft, preset: item.id }); speak(draft.call, item.id); }}>{item.label}</button>
          ))}
        </div>
      </R>
      <R d={210} y={10} style={{ marginTop: 16 }}>
        <p className="label" id="onb-help">What do you want help with?</p>
        <div role="group" aria-labelledby="onb-help" style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
          {HELP.map((item) => {
            const on = draft.help.includes(item);
            return <button key={item} type="button" className="chip" aria-pressed={on} onClick={() => change({ ...draft, help: on ? draft.help.filter((entry) => entry !== item) : [...draft.help, item] })}>{item}</button>;
          })}
        </div>
      </R>
      <div className="gap" />
      <Foot>
        <button type="button" className="btn link" onClick={back}>Back</button>
        <span className="grow" />
        <button type="button" className="btn link" onClick={() => { change({ ...draft, answered: false }); next(); }}>Skip</button>
        <button type="button" className="btn pri" onClick={() => { change({ ...draft, answered: true }); next(); }}>{review ? "Review what he knows" : "Continue"}</button>
      </Foot>
    </>
  );
}
