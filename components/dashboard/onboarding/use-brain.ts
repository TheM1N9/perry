"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { EngineView } from "@/convex/engines";
import { FREE_ENGINE, isRunnable, type EngineKind } from "@/convex/lib/engines";
import { errorText } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Id } from "@/convex/_generated/dataModel";

/** An engine as the Brain step shows it: its best entry across the connected computers, and where it stands. */
export type BrainEngine = {
  kind: EngineKind;
  label: string;
  runnerId: Id<"runners">;
  computer: string;
  view: EngineView;
  /**
   * ready: installed and signed in, so it answers now.
   * found: on this computer but not signed in: its desktop app, or its CLI. One tap sets it up.
   * free: OpenCode, whose free models need no account.
   * other: anything else Perry can install.
   */
  group: "ready" | "found" | "free" | "other";
  /** Why it is "found", for the line under its name. */
  found?: string;
  /** A one-line account, for a ready engine. */
  account?: string;
};

const distance = (engine: EngineView, online: boolean) => !online ? 4 : !engine.installed || engine.update?.need === "required" ? 3 : engine.signedIn ? 0 : 1;

function accountOf(engine: EngineView): string {
  if (!engine.signedIn) return "";
  if (!engine.auth.type && !engine.auth.label) return "Free models, no account needed";
  const plan = engine.auth.plan ? ` · ${engine.auth.plan[0].toUpperCase()}${engine.auth.plan.slice(1)} plan` : "";
  // A label that is only the kind of credential (oauth_token) says nothing to the owner.
  const label = engine.auth.label && !/[_]/.test(engine.auth.label) ? engine.auth.label : undefined;
  return label ? `Signed in with ${label}${plan}` : `Signed in${plan}`;
}

/** What Perry found for an engine, in the words of the Brain step. */
function foundOf(engine: EngineView): string {
  const app = engine.app?.name;
  if (app && !engine.installed) return `${app} app found on this computer`;
  if (app) return `${app} app found · not signed in`;
  return "Installed · not signed in";
}

/**
 * Every engine Perry could think with, from what the connected computers report, sorted into the groups the Brain
 * step lists: ready first, then what is found on this computer, then the free one, then the rest. One entry per
 * engine, from the computer it is closest to answering on. Undefined while loading.
 */
export function useBrainEngines(): BrainEngine[] | undefined {
  const { dashboardKey } = useSession();
  const computers = useQuery(api.engines.list, { key: dashboardKey });
  return useMemo(() => {
    if (!computers) return undefined;
    const best = new Map<EngineKind, { rank: number; entry: BrainEngine }>();
    for (const computer of computers) {
      for (const view of computer.engines) {
        if (!isRunnable(view.kind)) continue;
        const rank = distance(view, computer.online);
        if ((best.get(view.kind)?.rank ?? Infinity) <= rank) continue;
        const outdated = view.update?.need === "required";
        const ready = computer.online && view.installed && view.signedIn && !outdated;
        const found = computer.online && !ready && !outdated && (view.installed || Boolean(view.app));
        const group = ready ? "ready" : found ? "found" : view.kind === FREE_ENGINE ? "free" : "other";
        best.set(view.kind, { rank, entry: {
          kind: view.kind, label: view.label, runnerId: computer.id, computer: computer.name, view, group,
          ...(group === "found" ? { found: foundOf(view) } : {}),
          ...(group === "ready" ? { account: accountOf(view) } : {}),
        } });
      }
    }
    const order = { ready: 0, found: 1, free: 2, other: 3 } as const;
    return [...best.values()].map(({ entry }) => entry).sort((a, b) => order[a.group] - order[b.group] || a.label.localeCompare(b.label));
  }, [computers]);
}

/** Where setting an engine up stands, read from the engine itself: it is all in what the computer reports. */
export type SetUpState =
  | { step: "installing"; output?: string }
  | { step: "starting" }
  | { step: "browser"; url: string; needsCode: boolean }
  | { step: "code"; code: string; url: string }
  | { step: "terminal"; command: string }
  | { step: "credentials"; message: string }
  | { step: "finishing" }
  | { step: "error"; message: string }
  | { step: "ready" };

export function stateOf(engine: BrainEngine | undefined): SetUpState | null {
  if (!engine) return null;
  const { view } = engine;
  if (view.signedIn && view.installed) return { step: "ready" };
  const updating = view.updating;
  if (updating?.install && (updating.status === "queued" || updating.status === "waiting" || updating.status === "running")) return { step: "installing", output: updating.output };
  if (!view.installed) {
    if (updating?.install && updating.status === "error") return { step: "error", message: updating.error?.replace(/\.+$/, "") || `${view.label} didn't install. Try again` };
    return null;
  }
  const request = view.request;
  if (request?.kind === "login" && (request.status === "queued" || request.status === "running")) {
    const interaction = request.status === "running" ? request.interaction : undefined;
    if (!interaction) return { step: "starting" };
    if (interaction.type === "deviceCode") return { step: "code", code: interaction.userCode, url: interaction.verificationUrl };
    if (interaction.type === "browser") return { step: "browser", url: interaction.url, needsCode: Boolean((interaction as { needsCode?: boolean }).needsCode) };
    if (interaction.type === "terminal") return { step: "terminal", command: interaction.command };
    return { step: "credentials", message: interaction.message };
  }
  if (request?.kind === "login" && request.status === "error") return { step: "error", message: request.error?.replace(/\.+$/, "") ?? "The sign-in didn't finish" };
  if (request?.kind === "login" && request.status === "done") return { step: "finishing" };
  return null;
}

/**
 * One tap to set an engine up (api.engines.setUp): it installs the engine into Perry's own folder when it is not
 * there, then starts its sign-in. While one is being set up this follows it: when its install lands it asks for the
 * sign-in (setUp is safe to ask again, and does the next thing), and it says when the engine is ready or why it isn't.
 */
export function useSetUp(engines: BrainEngine[] | undefined, onReady: (kind: EngineKind) => void) {
  const { dashboardKey } = useSession();
  const setUp = useMutation(api.engines.setUp);
  const [active, setActive] = useState<EngineKind | null>(null);
  const [failure, setFailure] = useState("");
  /** The step setUp was last asked at for the active engine, so each step is asked for once. */
  const asked = useRef<string>("");
  const activeEngine = engines?.find((item) => item.kind === active);
  const state = stateOf(activeEngine);
  const onReadyRef = useRef(onReady);
  useEffect(() => { onReadyRef.current = onReady; });

  const ask = useCallback(async (engine: BrainEngine) => {
    try { await setUp({ key: dashboardKey, runnerId: engine.runnerId, engine: engine.kind }); }
    catch (cause) { setFailure(errorText(cause)); }
  }, [setUp, dashboardKey]);

  const start = useCallback((engine: BrainEngine) => {
    setFailure("");
    asked.current = `${engine.kind}:start`;
    setActive(engine.kind);
    void ask(engine);
  }, [ask]);

  // The install landed (or the app was already signed in elsewhere): ask for the sign-in once.
  const installed = Boolean(activeEngine?.view.installed);
  const signedIn = Boolean(activeEngine?.view.signedIn);
  const idle = activeEngine && (state === null || state.step === "finishing") && installed && !signedIn;
  useEffect(() => {
    if (!active || !activeEngine) return;
    if (signedIn && installed) { onReadyRef.current(active); setActive(null); return; }
    if (idle && asked.current !== `${active}:login`) { asked.current = `${active}:login`; void ask(activeEngine); }
  }, [active, activeEngine, idle, signedIn, installed, ask]);

  const close = useCallback(() => { setActive(null); setFailure(""); }, []);
  return { active, activeEngine, state: failure ? { step: "error", message: failure } as SetUpState : state, start, close };
}
