"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { ENGINES, type EngineKind } from "@/convex/lib/engines";

/**
 * What the chat panel keeps in this browser, in a few capped localStorage keys
 * rather than one key per chat: each holds the newest few dozen entries and
 * drops the oldest, so a dashboard used for months does not pile them up.
 */

/** The panel's surfaces, each at most once in its tabs. */
export const SURFACES = ["details", "files", "browser", "agents", "work", "terminal", "git", "devices"] as const;
export type SurfaceId = (typeof SURFACES)[number];
/** An agent's tab, named as the Board names its thread (convex/board.ts): a sub-agent by its chat, a background task by its own id. */
export type AgentTabId = `agent:${string}` | `task:${string}`;
export type TabId = SurfaceId | AgentTabId;
export type AgentTab = { id: AgentTabId; title: string; engine?: EngineKind };
export const isAgentTab = (id: unknown): id is AgentTabId => typeof id === "string" && /^(agent|task):[\w-]{1,64}$/.test(id);
/** Agents a chat's panel keeps open at once; opening one more closes the one open longest. */
const MAX_AGENTS = 12;

const CAP = 50;

const entries = z.record(z.string(), z.object({ at: z.number(), value: z.unknown() }));

function readMap(storage: string) {
  try { return entries.parse(JSON.parse(localStorage.getItem(storage) ?? "{}")); } catch { return {}; }
}

/** One entry of a capped key, or the schema's defaults. */
export function readCapped<T>(storage: string, id: string, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(readMap(storage)[id]?.value ?? {});
  return parsed.success ? parsed.data : schema.parse({});
}

/** Write one entry, keeping only the newest `CAP`. */
export function writeCapped(storage: string, id: string, value: unknown) {
  const map = readMap(storage);
  map[id] = { at: Date.now(), value };
  const kept = Object.entries(map).sort(([, a], [, b]) => b.at - a.at).slice(0, CAP);
  try { localStorage.setItem(storage, JSON.stringify(Object.fromEntries(kept))); } catch { /* storage full or blocked: not remembered */ }
}

/** The keys the floating workspace kept one of per chat, or per chat and scope; read once into nothing, and gone. */
let swept = false;
function sweepLegacy() {
  if (swept) return;
  swept = true;
  try {
    const old: string[] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith("perry.workspace.")) old.push(key);
    }
    for (const key of old) localStorage.removeItem(key);
  } catch { /* storage blocked: nothing to clean up */ }
}

const vTab = z.union([z.enum(SURFACES), z.custom<AgentTabId>(isAgentTab)]);
/**
 * A chat's panel: open or not, its tabs and the one shown, its width when
 * docked (unset: the default), whether it is widened, and whose files it shows.
 * `agents`: each agent tab's title and engine, so the tab reads right before the agent itself has loaded.
 */
const panelSchema = z.object({
  open: z.boolean().default(false),
  tabs: z.array(vTab).default([]),
  active: vTab.nullable().default(null),
  agents: z.record(z.string(), z.object({ title: z.string(), engine: z.enum(ENGINES).optional() })).default({}),
  width: z.number().optional(),
  wide: z.boolean().optional(),
  scope: z.enum(["chat", "project"]).default("chat"),
});
export type PanelState = z.infer<typeof panelSchema>;
const PANEL = "perry.panel";

/** The panel with this tab open and shown; an agent already open is only shown, under its latest name. */
export function withTab(was: PanelState, tab: SurfaceId | AgentTab): PanelState {
  if (typeof tab === "string") return { ...was, open: true, active: tab, tabs: was.tabs.includes(tab) ? was.tabs : [...was.tabs, tab] };
  const agents = { ...was.agents, [tab.id]: { title: tab.title.slice(0, 160), engine: tab.engine ?? was.agents[tab.id]?.engine } };
  if (was.tabs.includes(tab.id)) return { ...was, open: true, active: tab.id, agents };
  const oldest = was.tabs.filter(isAgentTab).length >= MAX_AGENTS ? was.tabs.find(isAgentTab) : undefined;
  if (oldest) delete agents[oldest];
  return { ...was, open: true, active: tab.id, agents, tabs: [...was.tabs.filter((id) => id !== oldest), tab.id] };
}

/** The panel without this tab: closing the last one closes it, closing the one shown shows its neighbour. */
export function withoutTab(was: PanelState, id: TabId): PanelState {
  const index = was.tabs.indexOf(id);
  if (index < 0) return was;
  const tabs = was.tabs.filter((tab) => tab !== id);
  const { [id]: _closed, ...agents } = was.agents;
  return { ...was, tabs, agents, open: tabs.length > 0 && was.open, active: was.active === id ? tabs[Math.min(index, tabs.length - 1)] ?? null : was.active };
}

/** Read in the browser only; the dashboard draws nothing before it has its key (shell.tsx), so there is no server render to match. */
const readPanel = (chatKey: string) => typeof window === "undefined" ? panelSchema.parse({}) : readCapped(PANEL, chatKey, panelSchema);

/**
 * The panel's state for one chat (or "new"), saved with each change. Read as the chat changes, in the same
 * render, so going from one chat with the panel open to another does not close it for a frame.
 */
export function usePanelState(chatKey: string) {
  const [state, setState] = useState(() => ({ key: chatKey, value: readPanel(chatKey) }));
  if (state.key !== chatKey) setState({ key: chatKey, value: readPanel(chatKey) });
  useEffect(sweepLegacy, []);
  const value = state.key === chatKey ? state.value : readPanel(chatKey);
  const update = (change: (current: PanelState) => PanelState) => setState((was) => {
    const next = change(was.key === chatKey ? was.value : readPanel(chatKey));
    writeCapped(PANEL, chatKey, next);
    return { key: chatKey, value: next };
  });
  return [value, update] as const;
}

/** How Files is shown for one chat or project: tree or gallery, the file open in it, and its open groups. */
export const filePrefs = z.object({
  mode: z.enum(["tree", "gallery"]).default("tree"), selected: z.string().optional(),
  expanded: z.record(z.string(), z.boolean()).default({}),
});
export type FilePrefs = z.infer<typeof filePrefs>;
export const FILES = "perry.files";

export function useFilePrefs(id: string) {
  const [state, setState] = useState(() => ({ id, value: readCapped(FILES, id, filePrefs) }));
  if (state.id !== id) setState({ id, value: readCapped(FILES, id, filePrefs) });
  const value = state.id === id ? state.value : readCapped(FILES, id, filePrefs);
  const update = (patch: Partial<FilePrefs>) => {
    const next = { ...value, ...patch };
    setState({ id, value: next });
    writeCapped(FILES, id, next);
  };
  return [value, update] as const;
}
