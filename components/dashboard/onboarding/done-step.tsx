"use client";

import { useEffect } from "react";
import { useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { ENGINE_LABELS } from "@/convex/lib/engines";
import { useSession } from "@/lib/session";
import { useChecklist } from "../get-started";
import { Foot, Lead, R, Spin, Tick } from "./kit";
import type { StepProps } from "./types";

/**
 * All set: a summary from what is really so, whose ticks pop in a quick wave that tightens toward the end, with what
 * was skipped marked "Later" (it waits in Get started in the sidebar). The confetti is the page's, one burst.
 */
export function DoneStep({ say, back, heading, name, personalized, opening, onOpen, error }: StepProps & { name: string; personalized: boolean; opening: boolean; onOpen: () => void; error: string }) {
  const { dashboardKey } = useSession();
  const status = useQuery(api.dashboard.getStatus, { key: dashboardKey });
  const checklist = useChecklist();
  useEffect(() => { say("We're going to get along great.", 500); }, [say]);
  const engine = status?.defaultEngine ? ENGINE_LABELS[status.defaultEngine] : undefined;
  const words: Record<string, [string, string]> = {
    engine: [`Brain: ${engine ?? "chosen"}`, "Choose a brain"],
    persona: ["Made it yours", "Make Perry yours"],
    app: ["An app connected", "Connect your apps"],
    phone: ["Phone paired", "Pair your phone"],
    hello: ["Said hello", "Say hello"],
    permissions: ["Permissions allowed", "Allow permissions"],
  };
  const rows: Array<[string, boolean]> = [["Perry moved in", true], ...(checklist?.items ?? []).map((item): [string, boolean] => {
    // Who Perry is is saved as the page ends, so what was just said counts already.
    const ok = item.done || (item.id === "persona" && personalized);
    return [words[item.id][ok ? 0 : 1], ok];
  })];
  return (
    <>
      <Lead ref={heading} sub="Perry's running, and he'll be here after a restart.">You&apos;re all <i>set</i>, {name || "friend"}</Lead>
      <R d={130} y={10} className="list" style={{ marginTop: 20 }}>
        {!checklist ? <div><Spin /></div> : rows.map(([text, ok], index) => (
          <div key={text}>
            <span className={`tick pop${ok ? "" : " later"}`} style={{ "--d": `${200 + index * 60 - index * index * 4}ms` } as React.CSSProperties}>{ok && <Tick size={11} />}</span>
            <h3 style={{ flex: 1, fontWeight: ok ? 600 : 500 }}>{text}</h3>
            {!ok && <span className="pill">Later</span>}
          </div>
        ))}
      </R>
      <R d={240} y={4} as="p" className="small" style={{ marginTop: 10 }}>Anything you skipped waits in <b style={{ color: "var(--ink)" }}>Get started</b> in the sidebar.</R>
      {error && <p className="small" role="alert" style={{ color: "var(--danger)", marginTop: 8 }}>{error}</p>}
      <div className="gap" />
      <Foot>
        <button type="button" className="btn link" onClick={back} disabled={opening}>Back</button>
        <span className="grow" />
        <button type="button" className="btn pri" onClick={onOpen} disabled={opening} aria-busy={opening || undefined}>{opening && <Spin />}Open Perry</button>
      </Foot>
    </>
  );
}
