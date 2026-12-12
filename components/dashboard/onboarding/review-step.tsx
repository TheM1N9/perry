"use client";

import { Foot, Lead, R } from "./kit";
import type { StepProps } from "./types";

/**
 * For someone who already has a USER.md: what Perry knows about them in every chat, to edit before the welcome page
 * saves, since saving replaces it. The old one stays in its history under Brain, so it can be restored.
 */
export function ReviewStep({ next, back, heading, text, edited, onChange, onRebuild }: StepProps & { text: string; edited: boolean; onChange: (text: string) => void; onRebuild: () => void }) {
  return (
    <>
      <Lead ref={heading} sub="What Perry knows about you in every chat. Edit anything. The old one stays in its history under Brain, so you can restore it.">Your <i>USER.md</i></Lead>
      <R d={130} y={10} style={{ marginTop: 16, flex: 1, minHeight: 160, display: "flex", flexDirection: "column", gap: 8 }}>
        <label className="label" htmlFor="onb-md" style={{ margin: 0 }}>USER.md</label>
        <textarea id="onb-md" className="field mono" value={text} spellCheck onChange={(event) => onChange(event.target.value)} style={{ height: "100%", minHeight: 160, padding: 12, fontSize: 13, lineHeight: 1.55, resize: "none" }} />
        {edited && <button type="button" className="btn link sm" style={{ alignSelf: "flex-start", padding: 0 }} onClick={onRebuild}>Rebuild from my answers</button>}
      </R>
      <div className="gap" />
      <Foot>
        <button type="button" className="btn link" onClick={back}>Back</button>
        <span className="grow" />
        <button type="button" className="btn pri" onClick={next}>Continue</button>
      </Foot>
    </>
  );
}
