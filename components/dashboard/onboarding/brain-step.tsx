"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { EngineKind } from "@/convex/lib/engines";
import { errorText } from "@/lib/format";
import { useSession } from "@/lib/session";
import { EngineMark, Foot, Icon, Lead, R, Sheet, Spin, Tick, useCopied } from "./kit";
import { useBrainEngines, useSetUp, type BrainEngine, type SetUpState } from "./use-brain";
import type { StepProps } from "./types";

/** The engines that get a one-tap "Already pay for one? Sign in" chip when nothing is found at all. */
const SIGN_IN_CHIPS: Array<[EngineKind, string]> = [["claude", "Claude"], ["codex", "ChatGPT"], ["gemini", "Gemini"], ["copilot", "GitHub Copilot"]];

/**
 * Brain: what Perry thinks with. What is signed in on this computer comes first with a radio; what is found on it
 * (an engine's desktop app, or its CLI signed out) has one-tap Set up, which installs when needed and then signs in
 * through the browser; OpenCode's free models are offered to anyone without a plan. Sign-in shows as a bottom sheet.
 */
export function BrainStep({ say, next, heading, later }: StepProps & { later: () => void }) {
  const { dashboardKey } = useSession();
  const engines = useBrainEngines();
  const status = useQuery(api.dashboard.getStatus, { key: dashboardKey });
  const choose = useMutation(api.dashboard.setDefaultEngine);
  const [picked, setPicked] = useState<EngineKind>();
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const said = useRef(false);

  const setup = useSetUp(engines, (kind) => {
    setPicked(kind);
    const label = engines?.find((item) => item.kind === kind)?.label ?? "It";
    say(kind === "opencode" ? "OpenCode is ready. Free, as promised." : `${label} is ready. Same account as your app.`);
  });

  const ready = useMemo(() => engines?.filter((item) => item.group === "ready") ?? [], [engines]);
  const found = useMemo(() => engines?.filter((item) => item.group === "found") ?? [], [engines]);
  const free = engines?.find((item) => item.group === "free");
  const others = useMemo(() => engines?.filter((item) => item.group === "other") ?? [], [engines]);
  // The saved default if it still answers, else the first that does; the owner still confirms it with the button.
  useEffect(() => {
    if (picked || !engines) return;
    const saved = status?.defaultEngine;
    const start = ready.find((item) => item.kind === saved) ?? ready[0];
    if (start) setPicked(start.kind);
  }, [engines, ready, status?.defaultEngine, picked]);

  useEffect(() => {
    if (!engines || said.current) return;
    said.current = true;
    if (ready.length) say(`${(ready.find((item) => item.kind === status?.defaultEngine) ?? ready[0]).label} is ready. Good pick.`, 650);
    else if (found.length) say("I found some things on this computer.", 650);
    else say("No AI plan? No problem. OpenCode is free.", 650);
  }, [engines, ready, found.length, say]);

  // What the sheet last showed stays in it while it slides away.
  const [shown, setShown] = useState<{ engine: BrainEngine; state: SetUpState | null }>();
  useEffect(() => { if (setup.activeEngine) setShown({ engine: setup.activeEngine, state: setup.state }); }, [setup.activeEngine, setup.state]);

  const nothing = engines !== undefined && ready.length === 0 && found.length === 0;
  const pickedEngine = engines?.find((item) => item.kind === picked && item.group === "ready");
  // OpenCode counts as found when its app is here, else it is the free row.
  const freeRow = free && !nothing ? free : undefined;
  const hero = nothing ? free : undefined;

  const use = async () => {
    if (!pickedEngine || busy) return;
    setBusy(true);
    setError("");
    try {
      await choose({ key: dashboardKey, engine: pickedEngine.kind });
      next();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };
  const radio = (engine: BrainEngine) => engine.group === "ready" ? () => { setPicked(engine.kind); say(`${engine.label} it is.`); } : undefined;

  return (
    <>
      <Lead ref={heading} sub={nothing ? "Nothing on this computer yet, so here is the easiest way to start." : "He thinks with an AI plan you already have. Here is what is on this computer."}>Pick Perry&apos;s <i>brain</i></Lead>

      {engines === undefined ? <R d={120} className="row" style={{ marginTop: 20 }}><Spin /><span className="small">Looking at this computer…</span></R>
        : engines.length === 0 ? <R d={120} className="row" style={{ marginTop: 20 }}><Spin /><span className="small">Waiting for this computer to say which engines it has…</span></R>
        : nothing ? (
          <>
            {hero && <R d={120} y={10} className="hero" style={{ marginTop: 18 }}>
              <div className="row">
                <span className="brand" style={{ width: 42, height: 42 }}><EngineMark kind="opencode" size={22} /></span>
                <div style={{ flex: 1 }}><p style={{ fontWeight: 600, fontSize: 16 }}>Start free with OpenCode</p><p className="small">No subscription and no account. Switch to Claude, ChatGPT or Gemini whenever you like.</p></div>
              </div>
              <div style={{ marginTop: 12 }}><Action engine={hero} setup={setup} primary label="Install OpenCode, free" /></div>
            </R>}
            <R d={180} y={6} as="p" className="label" style={{ marginTop: 16 }}>Already pay for one? Sign in, Perry installs it</R>
            <R d={200} y={6} style={{ display: "flex", flexWrap: "wrap", gap: 7 }}>
              {SIGN_IN_CHIPS.map(([kind, name]) => {
                const engine = engines.find((item) => item.kind === kind);
                return <button key={kind} type="button" className="chip" disabled={!engine || (setup.active !== null)} onClick={() => engine && setup.start(engine)}><EngineMark kind={kind} size={14} />{name}</button>;
              })}
            </R>
          </>
        ) : (
          <>
            <R d={120} y={8} style={{ marginTop: 16, display: "flex", alignItems: "baseline" }}>
              <p className="label" style={{ flex: 1 }}>Found on this computer</p>
              {others.length > 0 && <button type="button" className="btn link sm" style={{ height: 22, padding: 0 }} onClick={() => setMore((open) => !open)} aria-expanded={more}>{more ? "Fewer engines" : `+ ${others.length} more engines`}</button>}
            </R>
            <R d={150} y={10} className="list">
              {[...ready, ...found].map((engine) => <Line key={engine.kind} engine={engine} picked={picked === engine.kind} onPick={radio(engine)} setup={setup} />)}
            </R>
            {freeRow && (
              <R d={200} y={8} style={{ marginTop: 10 }}>
                <div className="free">
                  <span className="brand"><EngineMark kind="opencode" /></span>
                  <div style={{ flex: 1, minWidth: 0 }}><p style={{ fontWeight: 600, fontSize: 13.5 }}>No subscription? Use OpenCode, free</p><p className="small">Free models with no account. Switch any time.</p></div>
                  <Action engine={freeRow} setup={setup} primary label="Install" />
                </div>
              </R>
            )}
            {more && others.length > 0 && (
              <div className="list r" style={{ marginTop: 10, "--d": "0ms", "--y": "6px" } as React.CSSProperties}>
                {others.map((engine) => <Line key={engine.kind} engine={engine} picked={false} setup={setup} />)}
              </div>
            )}
          </>
        )}
      {error && <p className="small" role="alert" style={{ color: "var(--danger)", marginTop: 10 }}>{error}</p>}
      <div className="gap" />
      <Foot>
        <button type="button" className="btn link" onClick={later}>Set up later</button>
        <span className="grow" />
        <button type="button" className="btn pri" disabled={!pickedEngine || busy} onClick={() => void use()} aria-busy={busy || undefined}>
          {busy && <Spin />}<span key={pickedEngine?.kind ?? "none"} className="swap">{pickedEngine ? `Use ${pickedEngine.label}` : "Pick one to continue"}</span>
        </button>
      </Foot>

      <Sheet open={setup.active !== null} onClose={setup.close} label="Set up engine">
        {shown && <SignInSheet engine={shown.engine} state={shown.state} onRetry={() => setup.start(shown.engine)} onClose={setup.close} />}
      </Sheet>
    </>
  );
}

/** One engine in the list: a radio when it answers now, Set up when it is a tap away. */
function Line({ engine, picked, onPick, setup }: { engine: BrainEngine; picked: boolean; onPick?: () => void; setup: ReturnType<typeof useSetUp> }) {
  const ready = engine.group === "ready";
  const sub = ready ? engine.account : engine.found ?? (engine.view.installable ? "Perry installs it for you" : "Not available on this computer");
  const body = (
    <>
      <span className="radio" style={{ boxShadow: `inset 0 0 0 ${picked ? 6 : 1.5}px ${picked ? "var(--ink)" : ready ? "rgb(27 26 23 / .25)" : "rgb(27 26 23 / .1)"}` }} aria-hidden />
      <span className="brand"><EngineMark kind={engine.kind} /></span>
      <span style={{ flex: 1, minWidth: 0 }}><h3 style={{ display: "block" }}>{engine.label}</h3><span className="small" style={{ display: "block" }}>{sub}</span></span>
    </>
  );
  return (
    <div>
      {ready
        ? <button type="button" role="radio" aria-checked={picked} className="rowbtn" onClick={onPick}>{body}</button>
        : <div className="rowbtn" style={{ cursor: "default" }}>{body}</div>}
      {ready ? <span className="pill ok"><Tick />Ready</span> : <Action engine={engine} setup={setup} />}
    </div>
  );
}

/** Set up, Install, or the spinner of what is going on: the same button for every engine that is a tap away. */
function Action({ engine, setup, primary, label }: { engine: BrainEngine; setup: ReturnType<typeof useSetUp>; primary?: boolean; label?: string }) {
  const mine = setup.active === engine.kind;
  const working = mine && setup.state && setup.state.step !== "error";
  if (!engine.view.installable && !engine.view.installed) return <span className="small">Unavailable here</span>;
  if (working) return <button type="button" className="btn sm" onClick={() => undefined} disabled style={{ opacity: 1 }}><Spin />{setup.state?.step === "installing" ? "Installing" : "Signing in"}</button>;
  const idle = setup.active !== null && !mine;
  return <button type="button" className={`btn sm${primary ? " pri" : ""}`} disabled={idle} onClick={() => setup.start(engine)}>{label ?? (engine.view.installed ? "Sign in" : "Set up")}</button>;
}

/** What to do now, as a bottom sheet over the card: install, then a page in the browser or a code to enter. */
function SignInSheet({ engine, state, onRetry, onClose }: { engine: BrainEngine; state: SetUpState | null; onRetry: () => void; onClose: () => void }) {
  const { dashboardKey } = useSession();
  const submit = useMutation(api.engines.submitAuthCode);
  const [copied, copy] = useCopied();
  const [code, setCode] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const opened = useRef("");
  const url = state?.step === "browser" || state?.step === "code" ? state.url : "";
  // The sign-in page opens by itself once; the button is there when the browser would not let it.
  useEffect(() => {
    if (!url || opened.current === url) return;
    opened.current = url;
    window.open(url, "_blank", "noopener,noreferrer");
  }, [url]);
  const title = state?.step === "installing" ? `Installing ${engine.label}` : state?.step === "error" ? "That didn't finish" : state?.step === "terminal" ? "Last step, in a terminal" : state?.step === "browser" || state?.step === "code" ? "Finish in your browser" : `Setting up ${engine.label}`;
  const send = async () => {
    if (!code.trim() || sending) return;
    setSending(true);
    setProblem("");
    try { await submit({ key: dashboardKey, runnerId: engine.runnerId, engine: engine.kind, code }); setCode(""); }
    catch (cause) { setProblem(errorText(cause)); }
    finally { setSending(false); }
  };
  return (
    <>
      <div className="row"><span className="brand"><EngineMark kind={engine.kind} /></span><p style={{ fontWeight: 600, fontSize: 16, flex: 1 }}>{title}</p><button type="button" className="btn link" onClick={onClose}>Cancel</button></div>
      {(!state || state.step === "starting" || state.step === "finishing") && <p className="small row" style={{ marginTop: 14 }}><Spin />{state?.step === "finishing" ? "Finishing up…" : "Starting sign-in…"}</p>}
      {state?.step === "installing" && <p className="small row" style={{ marginTop: 14 }}><Spin />Installing into Perry&apos;s own folder. No terminal, no admin rights.</p>}
      {state?.step === "browser" && (
        <>
          <div style={{ marginTop: 12, borderRadius: 12, boxShadow: "0 0 0 1px var(--hair)", overflow: "hidden", fontSize: 12.5 }}>
            <div className="mono" style={{ padding: "7px 10px", background: "var(--paper-2)", color: "var(--ink-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{hostOf(state.url)}</div>
            <div style={{ padding: 14, display: "flex", alignItems: "center", gap: 10 }}><Spin />{state.needsCode ? "Copy the code the page shows, then paste it here." : "Waiting for you to approve Perry…"}</div>
          </div>
          {state.needsCode && (
            <form className="row" style={{ marginTop: 10 }} onSubmit={(event) => { event.preventDefault(); void send(); }}>
              <input className="field mono" aria-label="Code from the sign-in page" placeholder="Paste the code" value={code} onChange={(event) => setCode(event.target.value)} autoComplete="off" spellCheck={false} />
              <button type="submit" className="btn pri" disabled={!code.trim() || sending}>{sending && <Spin />}Send</button>
            </form>
          )}
          <p className="small" style={{ marginTop: 10 }}>Perry opened your browser. Sign in with the account your app uses; he never sees your password. <a href={state.url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--ink)" }}>Open the page again</a></p>
        </>
      )}
      {state?.step === "code" && (
        <>
          <p className="small" style={{ marginTop: 12 }}>Enter this code on the page that opened.</p>
          <div className="row" style={{ marginTop: 10, flexWrap: "wrap" }}>
            <span className="code" aria-label={`Code ${state.code.split("").join(" ")}`}>{state.code}</span>
            <button type="button" className="btn" onClick={() => copy(state.code)}><Icon name={copied ? "check" : "copy"} size={15} />{copied ? "Copied" : "Copy code"}</button>
            <a className="btn pri" href={state.url} target="_blank" rel="noopener noreferrer">Open the page<Icon name="external" size={15} /></a>
          </div>
          <p className="small row" style={{ marginTop: 12 }}><Spin />Waiting for you to approve Perry…</p>
        </>
      )}
      {state?.step === "terminal" && (
        <>
          <p className="small" style={{ marginTop: 12 }}>Perry couldn&apos;t open a sign-in here. As a last resort, run this in a terminal on {engine.computer}:</p>
          <div className="row" style={{ marginTop: 8 }}><code className="mono field" style={{ height: "auto", padding: "9px 12px", fontSize: 12.5, wordBreak: "break-all" }}>{state.command}</code><button type="button" className="btn" onClick={() => copy(state.command)}>{copied ? "Copied" : "Copy"}</button></div>
          <p className="small row" style={{ marginTop: 10 }}><Spin />Perry notices when you are signed in.</p>
        </>
      )}
      {state?.step === "credentials" && <p className="small" style={{ marginTop: 12 }}>{state.message}</p>}
      {state?.step === "error" && (
        <>
          <p className="err" role="alert">{state.message}.</p>
          <div className="row" style={{ marginTop: 12 }}><button type="button" className="btn pri" onClick={onRetry}>Try again</button></div>
        </>
      )}
      {problem && <p className="err" role="alert">{problem}</p>}
    </>
  );
}

function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}
